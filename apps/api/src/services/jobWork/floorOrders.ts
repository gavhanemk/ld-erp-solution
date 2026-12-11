import type { Prisma } from '@prisma/client'

/**
 * The Production Floor's own job work orders: one MO step at one outside
 * unit, made when pieces first go to it. Job Work Out's orders (made from a
 * store, docs/15) share the table but have no step, and sometimes no MO, so
 * every floor screen and report that lists orders asks for these only.
 */
export const FLOOR_ORDERS = { source: 'FLOOR' } as const satisfies Prisma.JobWorkOrderWhereInput

/** A floor order always has its MO and its step; this lets the type say so. */
export function hasMoAndStep<T extends { mo: unknown; step: unknown }>(o: T): o is T & { mo: NonNullable<T['mo']>; step: NonNullable<T['step']> } {
  return o.mo != null && o.step != null
}

/** The step ids of a list of floor orders, for a query over their stages. */
export const stepIdsOf = (orders: Array<{ stepId: string | null }>) => orders.map((o) => o.stepId).filter((id): id is string => id != null)
