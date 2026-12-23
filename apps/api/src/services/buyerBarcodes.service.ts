import type { Prisma } from '@ld-erp/database'
import { buyerBarcode, normaliseBuyerBarcode } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { buyerLabelsOf } from './buyerLabels.service'
import { findSticker } from './sticker/lookup'

/*
 * Customers' own barcodes, saved against our products (23 Dec 2026, docs/superpowers/specs/2026-12-23-barcode-
 * labelling-packing-design.md §7.5). Every buyer sticker we print is saved here (PRINTED), and a sticker the
 * customer sends ready-printed is linked by one scan per colour and size (SENT), so the scanner knows them all. A
 * barcode stands for one product — item and size — for that customer: one that would stand for two is refused.
 */

type Entry = { barcode: string; itemId: string; sizeId: string | null; soLineId: string | null }
type Product = { itemId: string; sizeId: string | null }
/** One barcode for two products: the one it has (saved before, or first in this save) and this one. */
export type Clash = { had: Product; now: Product; saved: boolean }

const sameProduct = (a: Product, b: Product) => a.itemId === b.itemId && (a.sizeId ?? null) === (b.sizeId ?? null)

/** Saves these barcodes for the customer: new ones get a row, ones it already has for the same product are kept. */
export async function registerBuyerBarcodes(
  tx: Prisma.TransactionClient,
  customerId: string,
  entries: Entry[],
  source: 'PRINTED' | 'SENT',
  userId: string | null,
  /** What to change, added to a clash's message. */
  hint: (c: Clash) => string = () => '',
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
        throw new AppError(`${e.barcode} is already ${customer.name}'s barcode for ${product(had)}; it can't also be ${product(e)}.${hint({ had, now: e, saved: true })}`, 400, 'BARCODE_CLASH')
      }
      kept.add(e.barcode)
      continue
    }
    const first = fresh.get(e.barcode)
    if (first && !sameProduct(first, e)) {
      throw new AppError(`${e.barcode} would be ${customer.name}'s barcode for both ${product(first)} and ${product(e)}.${hint({ had: first, now: e, saved: false })}`, 400, 'BARCODE_CLASH')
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

/** What to change when printed barcodes clash: the part of the pattern that would tell the two apart, or the sizes' order. */
function printHint(pattern: string) {
  const has = (re: RegExp) => re.test(pattern)
  return (c: Clash) => {
    if (c.had.itemId !== c.now.itemId) return has(/\{colou?r\}/i) ? ' Give each line its own colour code.' : " Add {colour} to the customer's barcode pattern."
    if (!has(/\{size(code)?\}/i)) return " Add {size} to the customer's barcode pattern."
    // The pattern has the size's place, and it has changed: a size added or moved in the size group.
    return c.saved ? ' The sizes have moved in the size run since it was first printed: put them back in their old order, or take the old barcode off under Link their ready-printed stickers.' : ''
  }
}

/**
 * The buyer stickers about to print, saved first: each counted size's barcode built from the saved sticker details.
 * The sheet prints these (printed: as the pattern makes it; barcode: as saved) and this MFD, so a printed sheet is
 * always a saved one. Refused (nothing saved, nothing printed) when one barcode would stand for two products.
 */
export async function printBuyerBarcodes(
  tx: Prisma.TransactionClient,
  moId: string,
  counts: Array<{ soLineId: string; sizeId: string; n: number }>,
  userId: string | null,
): Promise<{ made: number; kept: number; mfd: Date; barcodes: Array<{ soLineId: string; sizeId: string; barcode: string; printed: string }> }> {
  const data = await buyerLabelsOf(moId, tx)
  const pattern = data.profile.barcodePattern
  const entries: Entry[] = []
  const barcodes: Array<{ soLineId: string; sizeId: string; barcode: string; printed: string }> = []
  for (const c of counts.filter((x) => x.n > 0)) {
    const line = data.lines.find((l) => l.soLineId === c.soLineId)
    const size = line?.sizes.find((z) => z.sizeId === c.sizeId)
    if (!line || !size) throw new AppError(`That line or size is not on ${data.mo.moNumber}.`, 400, 'WRONG_LINE')
    const printed = buyerBarcode(pattern, { position: size.position, code: size.code, article: line.info.article, colour: line.info.colour, mfd: data.mfd })
    const barcode = normaliseBuyerBarcode(printed)
    if (!barcode) {
      throw new AppError(`The barcode pattern ${pattern} makes no barcode for ${line.itemCode} size ${size.code}: fill in its colour and article codes, or change the pattern.`, 400, 'EMPTY_BARCODE')
    }
    entries.push({ barcode, itemId: line.itemId, sizeId: size.sizeId, soLineId: line.soLineId })
    barcodes.push({ soLineId: line.soLineId, sizeId: size.sizeId, barcode, printed })
  }
  if (!entries.length) return { made: 0, kept: 0, mfd: data.mfd, barcodes }
  return { ...(await registerBuyerBarcodes(tx, data.customer.id, entries, 'PRINTED', userId, printHint(pattern))), mfd: data.mfd, barcodes }
}

/**
 * A saved barcode taken off (a sticker scanned into the wrong row, a colour code typed wrong): it no longer scans as
 * that product, and can be linked or printed again for the right one. Only the order's customer's, for the order's items.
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
