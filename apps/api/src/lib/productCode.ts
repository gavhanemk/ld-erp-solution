import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { COMPANY_STYLE_PREFIX, productCodeFor } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'

type Db = Prisma.TransactionClient | typeof prisma

/**
 * A style's In House Brand and the style part of its product code (23 Dec 2026, docs/superpowers/specs/
 * 2026-12-23-barcode-labelling-packing-design.md §7.1, §7.4). A finished piece's code starts with the In House
 * Brand's code and carries the product code: VHA-SH-2701-BL-M-000123.
 */

/** The brand of ours a style falls back to: the one marked default, else the oldest still in use. */
export async function defaultInHouseBrand(db: Db): Promise<{ id: string; code: string | null } | null> {
  return db.brand.findFirst({
    where: { type: { not: 'CUSTOM' }, isActive: true },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, code: true },
  })
}

/**
 * The brand of ours a style's pieces are coded under. A style under one of our own brands has that brand, whatever
 * was sent; a style under a customer's brand has the one picked, or keeps its own on an edit that leaves the field
 * out, or else takes the default.
 */
export async function resolveInHouseBrand(
  db: Db,
  data: { brandId?: string | null; inHouseBrandId?: string | null; brandType?: string | null },
  before?: { brandId?: string | null; inHouseBrandId?: string | null; brandType?: string | null } | null,
): Promise<string> {
  const brandId = data.brandId ?? before?.brandId
  if (brandId) {
    const brand = await db.brand.findUnique({ where: { id: brandId }, select: { id: true, type: true } })
    if (brand && brand.type !== 'CUSTOM') return brand.id
  }
  // Saved with one of our brand types but no Brand (older data): that type's brand, not the default.
  const type = brandId ? null : (data.brandType ?? before?.brandType)
  if (!data.inHouseBrandId && type && type !== 'CUSTOM') {
    const own = await db.brand.findFirst({
      where: { type: type as 'LD_COTTON_MILLS' | 'VHAGAR', isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    })
    if (own) return own.id
  }
  if (data.inHouseBrandId) {
    const picked = await db.brand.findUnique({ where: { id: data.inHouseBrandId }, select: { id: true, name: true, type: true } })
    if (!picked) throw new AppError('That brand is not in the Brands master.', 400, 'BRAND_NOT_FOUND')
    if (picked.type === 'CUSTOM') throw new AppError(`${picked.name} is an outside brand. Pick one of our own brands.`, 400, 'NOT_IN_HOUSE')
    return picked.id
  }
  if (data.inHouseBrandId === undefined && before?.inHouseBrandId) return before.inHouseBrandId
  const fallback = await defaultInHouseBrand(db)
  if (!fallback) throw new AppError('Add one of our own brands in Masters → In House Brands first.', 400, 'NO_IN_HOUSE_BRAND')
  return fallback.id
}

/**
 * A style's In House Brand, filled in now if it has none (a style saved by older code, or seed data): its own Brand
 * when that is one of ours, else the default — the same rule as a save (resolveInHouseBrand). Kept from then on.
 */
export async function ensureInHouseBrand(tx: Prisma.TransactionClient, styleId: string): Promise<{ id: string; code: string | null }> {
  const style = await tx.style.findUniqueOrThrow({ where: { id: styleId }, select: { brandId: true, brandType: true, inHouseBrand: { select: { id: true, code: true } } } })
  if (style.inHouseBrand) return style.inHouseBrand
  const id = await resolveInHouseBrand(tx, { brandId: style.brandId, brandType: style.brandType }, null)
  const saved = await tx.style.update({ where: { id: styleId }, data: { inHouseBrandId: id }, select: { inHouseBrand: { select: { id: true, code: true } } } })
  return saved.inHouseBrand ?? { id, code: null }
}

/**
 * The style part of a style's product code: the one it has, or worked out now and kept for good. Styles made
 * without one (seed data, older tools) get theirs the first time it is needed.
 */
export async function ensureProductCode(tx: Prisma.TransactionClient, styleId: string): Promise<string> {
  // A style that has its code (nearly always) is read without waiting, so two people tagging different orders do not
  // queue behind each other; only one without a code takes the lock, and reads again under it.
  const had = await tx.style.findUniqueOrThrow({ where: { id: styleId }, select: { productCode: true } })
  if (had.productCode) return had.productCode
  // One at a time, so two styles saved together never take the same code.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('style-product-code'))`
  const style = await tx.style.findUniqueOrThrow({ where: { id: styleId }, select: { code: true, productCode: true } })
  if (style.productCode) return style.productCode
  const brands = await tx.brand.findMany({ where: { code: { not: null } }, select: { code: true } })
  const takeOff = [COMPANY_STYLE_PREFIX, ...brands.map((b) => b.code as string)]
  // Only the codes it could meet: the short form, the whole code and their -2, -3…
  const whole = productCodeFor(style.code, [], new Set())
  const short = productCodeFor(style.code, takeOff, new Set())
  const near = await tx.style.findMany({
    where: { id: { not: styleId }, OR: [{ productCode: { startsWith: short } }, { productCode: { startsWith: whole } }] },
    select: { productCode: true },
  })
  const code = productCodeFor(style.code, takeOff, new Set(near.map((s) => s.productCode as string)))
  await tx.style.update({ where: { id: styleId }, data: { productCode: code } })
  return code
}
