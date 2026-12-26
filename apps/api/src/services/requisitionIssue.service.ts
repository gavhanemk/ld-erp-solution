import type { Prisma } from '@prisma/client'
import { packageRules, positionOf } from './package.service'

type Db = Prisma.TransactionClient

/**
 * The requisition window's issue (26 Dec 2026, the owner: "scan, then confirm
 * once", and stickers made in the window for stock that has none).
 *
 * Which of a requisition's lines are issued by their sticker — the item's
 * category says so, or it has stickers in store — and, for those, how much of
 * its stock in each store has no sticker yet: what the window offers to make
 * stickers for, instead of a typed box the server would refuse.
 */
export async function stickerFacts(db: Db, mrId: string) {
  const lines = await db.materialRequisitionLine.findMany({
    where: { mrId },
    select: { id: true, itemId: true, ownership: true, ownerCustomerId: true, item: { select: { categoryId: true } } },
  })
  if (!lines.length) return { bySticker: [] as string[], loose: [] as Array<{ lineId: string; warehouseId: string; store: string; qty: number }> }
  const rule = await packageRules(db)
  const itemIds = [...new Set(lines.map((l) => l.itemId))]
  // The stores each item is in: by its stock on the ledger, and by stickers still on a rack.
  const [held, stickered] = await Promise.all([
    db.$queryRaw<Array<{ itemId: string; warehouseId: string; store: string; ownership: string; ownerCustomerId: string | null }>>`
      SELECT DISTINCT l."itemId", l."warehouseId", w.name AS store, l.ownership::text AS ownership, l."ownerCustomerId"
      FROM ld_erp.stock_ledger l JOIN ld_erp.warehouses w ON w.id = l."warehouseId"
      WHERE l."itemId" = ANY(${itemIds}) AND l."sizeId" IS NULL
      GROUP BY l."itemId", l."warehouseId", w.name, l.ownership, l."ownerCustomerId"
      HAVING SUM(l."inQty" - l."outQty") > 0.0005`,
    db.stockPackage.groupBy({ by: ['itemId'], where: { itemId: { in: itemIds }, status: 'IN_STOCK' }, _count: true }),
  ])
  const hasStickers = new Set(stickered.map((s) => s.itemId))
  const bySticker = lines.filter((l) => hasStickers.has(l.itemId) || (l.item.categoryId ? rule(l.item.categoryId).tracked : false)).map((l) => l.id)
  const loose: Array<{ lineId: string; warehouseId: string; store: string; qty: number }> = []
  for (const l of lines) {
    if (!bySticker.includes(l.id)) continue
    const spots = held.filter((h) => h.itemId === l.itemId && h.ownership === l.ownership && (h.ownerCustomerId ?? null) === (l.ownerCustomerId ?? null))
    for (const s of spots) {
      const pos = await positionOf(db, { itemId: l.itemId, warehouseId: s.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId ?? null })
      if (pos.loose > 0.0005) loose.push({ lineId: l.id, warehouseId: s.warehouseId, store: s.store, qty: pos.loose })
    }
  }
  return { bySticker, loose }
}
