import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { lockRowNoKey } from '../../lib/lockRow'
import { nextMasterCode } from '../../lib/masterCode'

/**
 * The stores job work needs, made the first time they are needed (owner,
 * 14 Dec 2026: "can't we work without creating stores"), so nobody has to
 * create them by hand before the first send or the first damaged piece:
 *
 *   - a job worker's store, "<their name> (job work)": where goods sent to
 *     them are held, still our stock, until they come back (docs/15, D5);
 *   - one scrap store, "Scrap Store": where damaged and scrapped pieces are
 *     held as rejected until they are disposed of.
 *
 * Both are ordinary stores afterwards, renamed or given a distance in
 * Masters → Warehouses. Each is made inside the caller's transaction, with an
 * audit row in it, so a save that fails makes no store either.
 */

type Tx = Prisma.TransactionClient

export type StoreRef = { id: string; code: string; name: string }

/** The one company every store hangs off. */
async function companyIdOf(tx: Tx) {
  const company = await tx.company.findFirst({ select: { id: true } })
  if (!company) throw new AppError('Company profile is not set up yet. Seed the database first.', 409, 'NO_COMPANY')
  return company.id
}

/** `base`, or `more(2)`, `more(3)`… — the first name no store has, ignoring capitals (as the store master checks). */
async function freeStoreName(tx: Tx, base: string, more: (n: number) => string) {
  let name = base
  for (let n = 2; await tx.warehouse.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } }); n++) name = more(n)
  return name
}

async function audit(tx: Tx, userId: string | null | undefined, store: StoreRef & Record<string, unknown>, why: string) {
  if (!userId) return
  await tx.auditLog.create({
    data: { userId, module: 'masters', action: 'CREATE', entityType: 'Warehouse', entityId: store.id, after: { ...store, madeBecause: why } },
  })
}

/**
 * A job worker's store: their first active one, or one made now when they
 * have none. Holds the supplier first, so two sends at the same moment make
 * one store, not two. Refused for a supplier not switched on as a job worker,
 * or switched off.
 */
export async function ensureJobWorkerStore(
  tx: Tx,
  jobWorkerId: string,
  opts: { userId?: string | null; distanceKm?: number | null; why?: string } = {},
): Promise<StoreRef & { made: boolean }> {
  await lockRowNoKey(tx, 'supplier', jobWorkerId)
  const [s, theirs] = await Promise.all([
    tx.supplier.findUnique({ where: { id: jobWorkerId }, select: { name: true, isJobWorker: true, isActive: true } }),
    tx.warehouse.findFirst({ where: { jobWorkerId, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } }),
  ])
  if (!s) throw new AppError('That job worker does not exist', 404, 'NOT_FOUND')
  if (theirs) return { ...theirs, made: false }
  if (!s.isJobWorker) {
    throw new AppError(`${s.name} is not marked as a job worker. Switch on "Job worker" for them in Masters → Suppliers first.`, 400, 'NOT_JOB_WORKER')
  }
  if (!s.isActive) throw new AppError(`${s.name} is switched off. Reactivate them in Masters → Suppliers first.`, 400, 'INACTIVE')
  const name = await freeStoreName(tx, `${s.name} (job work)`, (n) => `${s.name} (job work ${n})`)
  const store = await tx.warehouse.create({
    data: {
      companyId: await companyIdOf(tx),
      code: await nextMasterCode('warehouse', {}, 0, tx),
      name,
      kind: 'JOB_WORK',
      jobWorkerId,
      distanceKm: opts.distanceKm ?? null,
    },
    select: { id: true, code: true, name: true },
  })
  await audit(tx, opts.userId, { ...store, kind: 'JOB_WORK', jobWorkerId }, opts.why ?? `${s.name}'s store, made for their job work`)
  return { ...store, made: true }
}

/**
 * Our scrap store: the first active one, or "Scrap Store" made now when
 * there is none. One lock for the whole install, so two inspections at the
 * same moment make one store, not two.
 */
export async function ensureScrapStore(tx: Tx, opts: { userId?: string | null; why?: string } = {}): Promise<StoreRef & { made: boolean }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ld_erp.scrap-store.create')::bigint)`
  const found = await tx.warehouse.findFirst({
    where: { kind: 'SCRAP', isActive: true, jobWorkerId: null },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  })
  if (found) return { ...found, made: false }
  const name = await freeStoreName(tx, 'Scrap Store', (n) => `Scrap Store ${n}`)
  const store = await tx.warehouse.create({
    data: { companyId: await companyIdOf(tx), code: await nextMasterCode('warehouse', {}, 0, tx), name, kind: 'SCRAP' },
    select: { id: true, code: true, name: true },
  })
  await audit(tx, opts.userId, { ...store, kind: 'SCRAP' }, opts.why ?? 'the first damaged or scrapped pieces')
  return { ...store, made: true }
}
