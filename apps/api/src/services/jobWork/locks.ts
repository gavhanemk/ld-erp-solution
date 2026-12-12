import type { Prisma } from '@prisma/client'

/**
 * One lock order for job work challans (owner, 12 Dec 2026): the challans
 * first, then their lines, each in id order. Every path that changes what a
 * challan holds — receive back, a receipt's cancel, sending on from a unit,
 * a challan's cancel, close by hand, value approval, an order's amend — takes
 * them this way before anything else, so two of them at once queue behind each
 * other rather than deadlock, and the second counts what is out after the
 * first. Taking them again in the same transaction is harmless.
 */
export async function lockChallans(db: Prisma.TransactionClient, challanIds: Array<string | null | undefined>) {
  const ids = [...new Set(challanIds.filter((x): x is string => !!x))].sort()
  if (!ids.length) return
  await db.$queryRaw`SELECT id FROM ld_erp.job_work_challans WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`
  await db.$queryRaw`SELECT id FROM ld_erp.job_work_challan_lines WHERE "challanId" = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`
}
