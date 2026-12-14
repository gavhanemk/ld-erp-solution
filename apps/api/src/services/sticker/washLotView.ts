import type { Prisma, PrismaClient } from '@prisma/client'

type Db = Prisma.TransactionClient | PrismaClient

/*
 * An order's wash lots as the floor shows them (docs/16 R25, R26): each with
 * the bundles that went in and the pieces each took in, and the bundles made
 * out of it when the washer mixed them. Reads only.
 */
export async function washLotsOf(db: Db, moId: string) {
  const lots = await db.washLot.findMany({
    where: { moId },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      code: true,
      stepId: true,
      status: true,
      recipe: true,
      startedAt: true,
      washedAt: true,
      closedAt: true,
      regroupReason: true,
      notes: true,
      printCount: true,
      vendor: { select: { id: true, name: true } },
      contractor: { select: { id: true, code: true, name: true } },
    },
  })
  if (!lots.length) return []
  const codes = lots.map((l) => l.code)
  const [into, outOf] = await Promise.all([
    db.traceLink.findMany({ where: { parentKind: 'BUNDLE', childKind: 'WASH_LOT', childCode: { in: codes }, reversedAt: null }, select: { parentCode: true, childCode: true, qty: true }, orderBy: { parentCode: 'asc' } }),
    db.traceLink.findMany({ where: { parentKind: 'WASH_LOT', childKind: 'BUNDLE', parentCode: { in: codes }, reversedAt: null }, select: { parentCode: true, childCode: true, qty: true }, orderBy: { childCode: 'asc' } }),
  ])
  const bundleIds = new Map(
    (await db.productionBundle.findMany({ where: { moId, code: { in: [...into.map((l) => l.parentCode), ...outOf.map((l) => l.childCode)] } }, select: { id: true, code: true } })).map((b) => [b.code, b.id]),
  )
  return lots.map((l) => {
    const bundles = into.filter((x) => x.childCode === l.code).map((x) => ({ id: bundleIds.get(x.parentCode) ?? null, code: x.parentCode, in: Number(x.qty) }))
    return {
      ...l,
      bundles,
      pieces: bundles.reduce((s, b) => s + b.in, 0),
      made: outOf.filter((x) => x.parentCode === l.code).map((x) => ({ id: bundleIds.get(x.childCode) ?? null, code: x.childCode, qty: Number(x.qty) })),
    }
  })
}
