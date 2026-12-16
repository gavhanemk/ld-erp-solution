import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'

/**
 * A customer's brand an order is made for (Masters → Outside Brands): there,
 * switched on, and not one of ours. A reference on the sales order and the
 * manufacturing order only (16 Dec 2026, the owner): document numbers come
 * from the order's own In House Brand, never from this.
 */
export async function outsideBrand(tx: Prisma.TransactionClient, brandId: string) {
  const brand = await tx.brand.findUnique({ where: { id: brandId }, select: { id: true, name: true, isActive: true, type: true } })
  if (!brand) throw new AppError('That outside brand does not exist', 400, 'BAD_BRAND')
  if (brand.type !== 'CUSTOM') throw new AppError(`${brand.name} is one of your own brands: pick it as the In house brand, and an outside brand from Masters → Outside Brands.`, 400, 'NOT_OUTSIDE_BRAND')
  if (!brand.isActive) throw new AppError(`The outside brand ${brand.name} is switched off in Masters → Outside Brands`, 400, 'INACTIVE')
  return brand
}
