import type { JobWorkOrderStatus, Prisma, PrismaClient } from '@prisma/client'

/**
 * The Production Floor's own job work orders: one MO step at one outside
 * unit, made when pieces first go to it. Job Work Out's orders (made from a
 * store, docs/15) share the table but have no step, and sometimes no MO, so
 * the floor's screens and functions ask for these only.
 *
 * Reports do not: ITC-04 and the Job Work Material report list store job work
 * (from its challans) and the floor's (from its transfers and returns) side by
 * side; their floor part just skips an order with no MO step (hasMoAndStep).
 */
export const FLOOR_ORDERS = { source: 'FLOOR' } as const satisfies Prisma.JobWorkOrderWhereInput

/** A floor order always has its MO and its step; this lets the type say so. */
export function hasMoAndStep<T extends { mo: unknown; step: unknown }>(o: T): o is T & { mo: NonNullable<T['mo']>; step: NonNullable<T['step']> } {
  return o.mo != null && o.step != null
}

/** The step ids of a list of floor orders, for a query over their stages. */
export const stepIdsOf = (orders: Array<{ stepId: string | null }>) => orders.map((o) => o.stepId).filter((id): id is string => id != null)

/**
 * A floor order still taking pieces. OPEN is the floor's word from before Job
 * Work Out Phase 5; data step 1 turns those into IN_PROGRESS, and until it has
 * run on a database the two are read alike (docs/15 §5.3).
 */
export const FLOOR_LIVE = ['IN_PROGRESS', 'OPEN'] as const satisfies JobWorkOrderStatus[]
export const isFloorLive = (status: JobWorkOrderStatus) => (FLOOR_LIVE as readonly JobWorkOrderStatus[]).includes(status)

/**
 * What the unit holds of each floor order now: what the order's own challans
 * sent less what came back on it, read off the ledger by order. Not by stage
 * and unit alone, where a closed order would show the next order's pieces.
 * Re-bundling or splitting at the unit moves pieces within the same place, so
 * it changes nothing here.
 */
export async function heldByOrder(db: PrismaClient | Prisma.TransactionClient, orders: Array<{ id: string; stepId: string | null; vendorId: string }>) {
  const out = new Map<string, number>(orders.map((o) => [o.id, 0]))
  if (!orders.length) return out
  const rows = await db.wipEntry.groupBy({
    by: ['eventId', 'stepId', 'vendorId'],
    where: { vendorId: { not: null }, event: { jobWorkOrderId: { in: orders.map((o) => o.id) } } },
    _sum: { qty: true },
  })
  const events = rows.length ? await db.wipEvent.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.eventId))] } }, select: { id: true, jobWorkOrderId: true } }) : []
  const orderOf = new Map(events.map((e) => [e.id, e.jobWorkOrderId]))
  const byId = new Map(orders.map((o) => [o.id, o]))
  for (const r of rows) {
    const o = byId.get(orderOf.get(r.eventId) ?? '')
    if (!o || r.stepId !== o.stepId || r.vendorId !== o.vendorId) continue
    out.set(o.id, (out.get(o.id) ?? 0) + (r._sum.qty ?? 0))
  }
  for (const [id, n] of out) out.set(id, Math.max(0, n))
  return out
}
