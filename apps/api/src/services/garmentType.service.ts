import type { Prisma, PrismaClient } from '@prisma/client'
import { garmentKey } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'

type Db = PrismaClient | Prisma.TransactionClient

/**
 * The garment types in use (2 Dec 2026): read from the styles and from the
 * routings made for a garment type, one entry per type however it was
 * spelled ("Shirt", "Shirts", "SHIRT"), under the spelling used most. No
 * master of its own: the Style form offers these and still takes a new one.
 */
export async function garmentTypes(db: Db) {
  const [styles, routings] = await Promise.all([
    db.style.groupBy({ by: ['category'], where: { category: { not: null } }, _count: { _all: true } }),
    db.routing.findMany({
      where: { styleId: null, category: { not: null } },
      select: { id: true, code: true, name: true, category: true, isActive: true, updatedAt: true, _count: { select: { steps: true } } },
      orderBy: { updatedAt: 'desc' },
    }),
  ])
  const byKey = new Map<string, { spellings: Map<string, number>; styles: number; routings: typeof routings }>()
  const entry = (text: string) => {
    const key = garmentKey(text)
    if (!key) return null
    let e = byKey.get(key)
    if (!e) byKey.set(key, (e = { spellings: new Map(), styles: 0, routings: [] }))
    return e
  }
  for (const s of styles) {
    const e = entry(s.category ?? '')
    if (!e) continue
    const name = s.category!.trim()
    e.spellings.set(name, (e.spellings.get(name) ?? 0) + s._count._all)
    e.styles += s._count._all
  }
  for (const r of routings) {
    const e = entry(r.category ?? '')
    if (!e) continue
    const name = r.category!.trim()
    e.spellings.set(name, (e.spellings.get(name) ?? 0) + 1)
    e.routings.push(r)
  }
  return [...byKey.entries()]
    .map(([key, e]) => {
      const name = [...e.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
      // The one a style of this type follows: the active routing changed last (trackedRoutings).
      const template = e.routings.find((r) => r.isActive) ?? null
      return {
        id: key,
        key,
        name,
        styles: e.styles,
        routings: e.routings.length,
        template: template ? { id: template.id, code: template.code, name: template.name, steps: template._count.steps } : null,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** A typed garment type in the spelling already used for that type ("shirts" → "Shirt"), or as typed when it is new. */
export async function canonicalGarment(db: Db, typed: string | null | undefined): Promise<string | null> {
  const text = (typed ?? '').trim()
  if (!text) return null
  const key = garmentKey(text)
  if (!key) return text
  const known = (await garmentTypes(db)).find((t) => t.key === key)
  return known?.name ?? text
}

/**
 * A routing a style may be chosen to follow: one that is shared — made for a
 * garment type, or for any style — and in use. One made for another style is
 * that style's own; it is copied, not shared.
 */
export async function assertAssignable(db: Db, routingId: string) {
  const r = await db.routing.findUnique({ where: { id: routingId }, select: { id: true, code: true, name: true, styleId: true, isActive: true, style: { select: { code: true } } } })
  if (!r) throw new AppError('That routing is no longer there.', 400, 'ROUTING_NOT_FOUND')
  if (r.styleId) {
    throw new AppError(
      `${r.code} is ${r.style?.code ?? 'another style'}'s own routing. Pick a shared one (for a garment type, or any style), or copy it for this style.`,
      400,
      'ROUTING_NOT_SHARED',
    )
  }
  if (!r.isActive) throw new AppError(`${r.code} is not offered on new orders. Switch it back on in Routings, or pick another.`, 400, 'ROUTING_INACTIVE')
  return r
}
