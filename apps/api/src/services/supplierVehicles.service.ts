import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

/**
 * Vehicle numbers kept per supplier (owner, 10 Dec 2026).
 *
 * Every vehicle a supplier's goods come in on is kept against that supplier
 * for good, and Receive goods offers them again the next time that supplier
 * delivers. One row per vehicle per supplier: two spellings of the same plate
 * ("MH 04 AB 1234", "mh04ab1234") are one vehicle, matched on its letters and
 * digits. The row keeps the plate as it was last written, how many receipts it
 * has come in on, and when it last did.
 */

type Db = Pick<PrismaClient, 'supplierVehicle'> | Prisma.TransactionClient

/** What makes two spellings one vehicle: letters and digits, in capitals. */
export const vehicleKeyOf = (vehicleNo: string) => vehicleNo.toUpperCase().replace(/[^A-Z0-9]/g, '')

/** A plate as it is kept and shown: capitals, single spaces. */
export const tidyVehicle = (vehicleNo: string) => vehicleNo.trim().toUpperCase().replace(/\s+/g, ' ')

/**
 * Note that a receipt came in on this vehicle: kept for the supplier if new,
 * counted again if not. One statement, so two receipts saved at the same
 * moment cannot make two rows for one vehicle. Run inside the receipt's own
 * transaction: if the receipt does not save, nothing is kept.
 */
export async function rememberVehicle(
  tx: Prisma.TransactionClient,
  supplierId: string | null | undefined,
  vehicleNo: string | null | undefined,
  userId: string | null = null,
): Promise<void> {
  if (!supplierId || !vehicleNo) return
  const key = vehicleKeyOf(vehicleNo)
  if (!key) return
  const shown = tidyVehicle(vehicleNo)
  await tx.$executeRaw`
    INSERT INTO ld_erp.supplier_vehicles ("id", "supplierId", "vehicleNo", "vehicleKey", "useCount", "lastUsedAt", "createdAt", "createdById")
    VALUES (${`sv${randomUUID().replace(/-/g, '').slice(0, 23)}`}, ${supplierId}, ${shown}, ${key}, 1, now(), now(), ${userId})
    ON CONFLICT ("supplierId", "vehicleKey")
    DO UPDATE SET "vehicleNo" = EXCLUDED."vehicleNo", "useCount" = supplier_vehicles."useCount" + 1, "lastUsedAt" = now()`
}

/** A supplier's vehicles, the most recently used first. */
export function vehiclesOf(db: Db, supplierId: string) {
  return db.supplierVehicle.findMany({
    where: { supplierId },
    orderBy: [{ lastUsedAt: 'desc' }, { vehicleNo: 'asc' }],
    select: { id: true, vehicleNo: true, useCount: true, lastUsedAt: true },
    take: 200,
  })
}
