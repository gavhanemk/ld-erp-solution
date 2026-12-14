import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { createRoutingSchema } from '../schemas/master.schemas'
import { createRouting } from '../services/routing.service'
import { assertAssignable } from '../services/garmentType.service'
import { takeStyleCode } from './masterCode'
import { resolveStyleColours } from './styleColours'
import { resolveStyleFabric, resolveStyleLists } from './styleLists'
import { resolveWashCare } from './washCare'

type Db = Prisma.TransactionClient | typeof prisma

/**
 * How a style is saved, wherever it is made (14 Dec 2026, the owner: "keep
 * same form for style"): Masters → Styles and a sample's style run these same
 * rules, so the two can never drift apart.
 */

export const styleInclude = {
  sizeGroup: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  fabricItem: { select: { id: true, code: true, name: true } },
}

/**
 * A routing made on the New Style form (8 Dec 2026), sent with the style. It
 * is saved with the style or not at all: nothing reaches Routing Masters until
 * the style is saved. `forThisStyle`: for the style being made, whose id it
 * takes once the style has one.
 */
export const newStyleRoutingSchema = createRoutingSchema.innerType().extend({ forThisStyle: z.boolean().optional() })
export type NewStyleRouting = z.infer<typeof newStyleRoutingSchema>

/**
 * A style's details as they are kept: colours from the Colours master in its
 * spelling (one the style already had may stay as it is); wash care, garment,
 * collar, sleeve and fit from Dropdown Lists; the fabric from Raw Materials →
 * Fabric; a routing chosen must be a shared one in use; the brand picked
 * decides the kind (LD Cotton Mills, VHAGAR, Custom), and a new style must
 * have one or the other.
 */
export async function prepareStyleInput(
  input: Record<string, unknown>,
  before: Record<string, unknown> | null,
  db: Db = prisma,
): Promise<Record<string, unknown>> {
  const had = before ?? undefined
  const coloured = Array.isArray(input.colors)
    ? { ...input, colors: await resolveStyleColours(input.colors as string[], (before?.colors as string[] | undefined) ?? [], db) }
    : input
  const data = await resolveStyleFabric(await resolveStyleLists(await resolveWashCare(coloured, had, db), had, db), had, db)
  if (typeof data.assignedRoutingId === 'string' && data.assignedRoutingId) await assertAssignable(db, data.assignedRoutingId)
  if (typeof data.brandId === 'string' && data.brandId) {
    const brand = await db.brand.findUnique({ where: { id: data.brandId }, select: { type: true, isActive: true } })
    if (!brand) throw new AppError('That brand is not in the Brands master.', 400, 'BRAND_NOT_FOUND')
    return { ...data, brandType: brand.type }
  }
  if (!before && !data.brandType) throw new AppError('Pick the brand the style is made under.', 400, 'BRAND_REQUIRED')
  return data
}

/**
 * A new style, its code and (when made on its form) its routing, inside the
 * caller's transaction: the code is taken from its run's counter there
 * (LDCM-SH-2701, 12 Dec 2026), so a save that fails gives the number back. A
 * code given (an import of existing styles) is kept.
 */
export async function createStyleRecord(
  tx: Prisma.TransactionClient,
  style: Record<string, unknown>,
  newRouting: NewStyleRouting | undefined,
  userId: string,
) {
  const code = typeof style.code === 'string' && style.code ? style.code : await takeStyleCode(tx, style)
  const created = await tx.style.create({ data: { ...style, code } as Prisma.StyleUncheckedCreateInput, include: styleInclude })
  if (!newRouting) return { created, routing: null }
  const { forThisStyle, ...routingData } = newRouting
  const { routing } = await createRouting(
    tx,
    {
      ...routingData,
      styleId: forThisStyle ? created.id : (routingData.styleId ?? null),
      category: forThisStyle ? null : (routingData.category ?? null),
    },
    userId,
  )
  return { created, routing }
}
