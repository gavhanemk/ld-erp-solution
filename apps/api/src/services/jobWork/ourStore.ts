import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

/**
 * A store goods from a job worker come into — each line of a Receive back, and
 * the store an inspection's passed goods go to (code review, 12 Dec 2026): in
 * use, ours — not a job worker's — and not a transit store. Checked on the
 * server, whatever the screen offered.
 */
export async function assertOurStore(db: Prisma.TransactionClient, warehouseId: string, what: string) {
  const w = await db.warehouse.findUnique({ where: { id: warehouseId }, select: { isActive: true, kind: true, name: true, jobWorkerId: true } })
  if (!w) throw new AppError('That store does not exist.', 404, 'NOT_FOUND')
  if (!w.isActive) throw new AppError(`${w.name} is not in use. ${what} come into a store of ours that is.`, 400, 'BAD_WAREHOUSE')
  if (w.kind === 'JOB_WORK' || w.jobWorkerId) throw new AppError(`${w.name} is a job worker's store. ${what} come into one of ours.`, 400, 'BAD_WAREHOUSE')
  if (w.kind === 'TRANSIT') throw new AppError(`${w.name} is a transit store, for goods on the road. ${what} come into a store of ours.`, 400, 'BAD_WAREHOUSE')
  return w
}
