import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { barcodesFor, skuKey } from '../services/barcode.service'

/*
 * A style's MRP by size: every colour and size of it, and the MRP a size carries when it differs from the style's.
 * Each size's row keeps the hidden number it was given (no GS1 barcode is shown or printed since 23 Dec 2026).
 */

const router = Router()
const MODULE = 'masters'

/** Every colour (finished item) and size of the style, as rows. */
async function skusOf(styleId: string) {
  const style = await prisma.style.findUnique({
    where: { id: styleId },
    select: {
      id: true,
      code: true,
      name: true,
      mrp: true,
      sizeGroup: { select: { sizes: { select: { id: true, code: true, sequence: true }, orderBy: { sequence: 'asc' } } } },
    },
  })
  if (!style) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
  const items = await prisma.item.findMany({
    where: { styleId, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} } },
    select: { id: true, code: true, color: true },
    orderBy: [{ color: 'asc' }, { code: 'asc' }],
  })
  const sizes = style.sizeGroup?.sizes.length ? style.sizeGroup.sizes : [{ id: null as string | null, code: '', sequence: 0 }]
  const skus = items.flatMap((i) => sizes.map((s) => ({ itemId: i.id, itemCode: i.code, color: i.color ?? '', sizeId: s.id, size: s.code })))
  return { style, skus }
}

router.get('/styles/:styleId/barcodes', requirePermission(MODULE, 'view'), async (req, res) => {
  const { style, skus } = await skusOf(req.params.styleId)
  const have = await prisma.retailBarcode.findMany({
    where: { itemId: { in: [...new Set(skus.map((s) => s.itemId))] } },
    select: { id: true, itemId: true, sizeId: true, mrp: true },
  })
  const byKey = new Map(have.map((b) => [skuKey(b.itemId, b.sizeId), b]))
  res.json({
    success: true,
    data: {
      style: { code: style.code, name: style.name, mrp: style.mrp == null ? null : Number(style.mrp) },
      rows: skus.map((s) => {
        const b = byKey.get(skuKey(s.itemId, s.sizeId))
        return { ...s, mrp: b?.mrp == null ? null : Number(b.mrp) }
      }),
    },
  })
})

const editSchema = z.object({
  itemId: z.string().min(1),
  sizeId: z.string().min(1).nullable(),
  mrp: z.number().min(0).max(9_999_999).nullable().optional(),
})

/** A size's own MRP. Its row keeps the hidden number it was given (the column is required); none is ever shown. */
router.patch('/barcodes', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = editSchema.parse(req.body)
  const row = await prisma.$transaction(async (tx) => {
    const had = await tx.retailBarcode.findFirst({ where: { itemId: data.itemId, sizeId: data.sizeId } })
    if (had) return data.mrp !== undefined ? tx.retailBarcode.update({ where: { id: had.id }, data: { mrp: data.mrp } }) : had
    // A size's first MRP: its row, then the MRP on it.
    const got = await barcodesFor(tx, [{ itemId: data.itemId, sizeId: data.sizeId }], req.user?.id ?? null)
    const b = got.get(skuKey(data.itemId, data.sizeId))
    if (!b) throw new AppError('Could not save the MRP for that size.', 400, 'NO_SIZE_ROW')
    return tx.retailBarcode.update({ where: { ean: b.ean }, data: { mrp: data.mrp ?? null } })
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'RetailBarcode', entityId: row.id, after: row })
  res.json({ success: true, data: { mrp: row.mrp == null ? null : Number(row.mrp) } })
})

export default router
