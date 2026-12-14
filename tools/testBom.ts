import type { Prisma } from '@prisma/client'

/**
 * An approved BOM for a check's own colours of a style: an MO is released only when every line has
 * one, and a challan to a unit takes its value per piece from it (main, #165 and #171, 14 Dec 2026).
 * One line, a raw material at ₹100 a piece, so that value is there. Inside a check's transaction it is
 * rolled back with the rest; a demo setup's stays, named ZZTEST.
 */
export async function approvedBom(tx: Prisma.TransactionClient, styleId: string, colours: string | string[]) {
  const list = Array.isArray(colours) ? colours : [colours]
  const item = await tx.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, orderBy: { code: 'asc' }, select: { id: true } })
  return tx.bOM.create({
    data: {
      styleId,
      color: list[0],
      colors: list,
      version: `ZZTEST-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      status: 'APPROVED',
      approvedAt: new Date(),
      lines: { create: [{ componentItemId: item.id, qtyPerUnit: 1, effectiveQty: 1, unitCost: 100, totalCost: 100, sortOrder: 0 }] },
    },
    select: { id: true },
  })
}
