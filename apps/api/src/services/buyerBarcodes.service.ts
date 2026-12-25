import type { Prisma } from '@ld-erp/database'
import { normaliseBuyerBarcode } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { buyerLabelsOf } from './buyerLabels.service'
import { findSticker } from './sticker/lookup'

/*
 * Customers' own barcodes, saved against our products (23 Dec 2026, docs/superpowers/specs/2026-12-23-barcode-
 * labelling-packing-design.md §7.5). We don't print customers' stickers (owner, 23 Dec 2026): a sticker the customer
 * sends ready-printed is linked by one scan per colour and size (SENT), so the scanner knows it. A barcode stands for
 * one product — item and size — for that customer: one that would stand for two is refused.
 */

type Entry = { barcode: string; itemId: string; sizeId: string | null; soLineId: string | null }
type Product = { itemId: string; sizeId: string | null }

const sameProduct = (a: Product, b: Product) => a.itemId === b.itemId && (a.sizeId ?? null) === (b.sizeId ?? null)

/** Saves these barcodes for the customer: new ones get a row, ones it already has for the same product are kept. */
export async function registerBuyerBarcodes(
  tx: Prisma.TransactionClient,
  customerId: string,
  entries: Entry[],
  source: 'PRINTED' | 'SENT',
  userId: string | null,
): Promise<{ made: number; kept: number }> {
  const wanted = entries.map((e) => ({ ...e, barcode: normaliseBuyerBarcode(e.barcode) }))
  if (wanted.some((e) => !e.barcode)) throw new AppError("Scan or type the sticker's barcode first.", 400, 'NO_BARCODE')
  // One save at a time per customer, so two people printing at once never save one barcode twice.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`buyer-barcodes:${customerId}`}))`
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { name: true } })
  const saved = new Map(
    (
      await tx.buyerBarcode.findMany({
        where: { customerId, barcode: { in: [...new Set(wanted.map((e) => e.barcode))] } },
        select: { barcode: true, itemId: true, sizeId: true },
      })
    ).map((b) => [b.barcode, b]),
  )

  // What people read for a product: SHI-002/BL size M.
  const itemIds = [...new Set([...wanted.map((e) => e.itemId), ...[...saved.values()].map((b) => b.itemId)])]
  const sizeIds = [...new Set([...wanted.map((e) => e.sizeId), ...[...saved.values()].map((b) => b.sizeId)].filter((x): x is string => !!x))]
  const [items, sizes] = await Promise.all([
    tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, code: true } }),
    sizeIds.length ? tx.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } }) : [],
  ])
  const itemCode = new Map(items.map((i) => [i.id, i.code]))
  const sizeCode = new Map(sizes.map((z) => [z.id, z.code]))
  const product = (p: { itemId: string; sizeId: string | null }) => `${itemCode.get(p.itemId) ?? 'an item'}${p.sizeId ? ` size ${sizeCode.get(p.sizeId) ?? ''}` : ''}`

  const fresh = new Map<string, Entry>()
  const kept = new Set<string>()
  for (const e of wanted) {
    const had = saved.get(e.barcode)
    if (had) {
      if (!sameProduct(had, e)) {
        throw new AppError(`${e.barcode} is already ${customer.name}'s barcode for ${product(had)}; it can't also be ${product(e)}.`, 400, 'BARCODE_CLASH')
      }
      kept.add(e.barcode)
      continue
    }
    const first = fresh.get(e.barcode)
    if (first && !sameProduct(first, e)) {
      throw new AppError(`${e.barcode} would be ${customer.name}'s barcode for both ${product(first)} and ${product(e)}.`, 400, 'BARCODE_CLASH')
    }
    if (!first) fresh.set(e.barcode, e)
  }
  if (fresh.size) {
    await tx.buyerBarcode.createMany({
      data: [...fresh.values()].map((e) => ({ customerId, barcode: e.barcode, itemId: e.itemId, sizeId: e.sizeId, soLineId: e.soLineId, source, createdById: userId })),
    })
  }
  return { made: fresh.size, kept: kept.size }
}

/**
 * A saved barcode taken off (a sticker scanned into the wrong row): it no longer scans as that product, and can be
 * linked again to the right one. Only the order's customer's, for the order's items.
 */
export async function removeBuyerBarcode(tx: Prisma.TransactionClient, moId: string, barcodeId: string): Promise<{ barcode: string; source: 'PRINTED' | 'SENT' }> {
  const data = await buyerLabelsOf(moId, tx)
  const row = await tx.buyerBarcode.findUnique({ where: { id: barcodeId }, select: { id: true, barcode: true, source: true, customerId: true, itemId: true } })
  if (!row || row.customerId !== data.customer.id || !data.lines.some((l) => l.itemId === row.itemId)) {
    throw new AppError(`That barcode is not one of ${data.customer.name}'s on ${data.mo.moNumber}.`, 404, 'NOT_FOUND')
  }
  await tx.buyerBarcode.delete({ where: { id: row.id } })
  return { barcode: row.barcode, source: row.source }
}

/**
 * A customer's ready-printed stickers linked to our product: one scanned sticker per colour and size. hidden: the
 * barcodes that are also one of our own codes, so the scanner shows ours first — saved, but the person is told.
 */
export async function linkBuyerBarcodes(
  tx: Prisma.TransactionClient,
  moId: string,
  links: Array<{ soLineId: string; sizeId: string | null; barcode: string }>,
  userId: string | null,
): Promise<{ made: number; kept: number; hidden: string[] }> {
  const data = await buyerLabelsOf(moId, tx)
  const entries = links.map((k): Entry => {
    const line = data.lines.find((l) => l.soLineId === k.soLineId)
    if (!line || (k.sizeId && !line.sizes.some((z) => z.sizeId === k.sizeId))) {
      throw new AppError(`That line or size is not on ${data.mo.moNumber}.`, 400, 'WRONG_LINE')
    }
    return { barcode: k.barcode, itemId: line.itemId, sizeId: k.sizeId ?? null, soLineId: line.soLineId }
  })
  const out = await registerBuyerBarcodes(tx, data.customer.id, entries, 'SENT', userId)
  const hidden: string[] = []
  for (const barcode of new Set(entries.map((e) => normaliseBuyerBarcode(e.barcode)))) {
    if ((await findSticker(tx, barcode))?.kind !== 'BUYER') hidden.push(barcode)
  }
  return { ...out, hidden }
}
