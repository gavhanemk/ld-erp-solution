import type { Prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'

/*
 * A row per finished item (style and colour) and size, holding that size's own MRP (retail_barcodes).
 *
 * Our own codes only (23 Dec 2026, the owner: "we are not using gs1, we are creating our own barcodes"): a piece's
 * tag carries the piece's own code (garment.service), never a 13-digit number. Each row still keeps the internal
 * number it was given — 200, the next number, the check digit — because the column is required and unique; it is
 * never shown or printed. A number once given is never given again, even if the size or colour goes away.
 */

/** Internal numbers start with this: GS1 keeps numbers starting with 2 for a company's own use. */
export const STORE_PREFIX = '200'

/** The EAN-13 check digit for the first twelve digits. */
export function eanCheckDigit(d12: string): number {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3)
  return (10 - (sum % 10)) % 10
}

/** The prefix, item reference `ref` and check digit, as thirteen digits. */
export function makeEan13(prefix: string, ref: number): string {
  const room = 12 - prefix.length
  const r = String(ref).padStart(room, '0')
  if (r.length > room) throw new AppError(`Every internal number under ${prefix} has been given out.`, 400, 'NUMBERS_FULL')
  return prefix + r + eanCheckDigit(prefix + r)
}

export const skuKey = (itemId: string, sizeId: string | null) => `${itemId}|${sizeId ?? ''}`

/** The company row, held until the transaction ends, so two people never get the same number. */
async function lockCompany(tx: Prisma.TransactionClient) {
  const [company] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM ld_erp.company ORDER BY id LIMIT 1 FOR UPDATE`
  return company
}

/** The number after the highest internal number given so far. */
async function nextStoreRef(tx: Prisma.TransactionClient): Promise<number> {
  const [top] = await tx.$queryRaw<Array<{ ean: string | null }>>`
    SELECT max(ean) AS ean FROM ld_erp.retail_barcodes WHERE ean LIKE ${STORE_PREFIX + '%'} AND length(ean) = 13`
  return top?.ean ? Number(top.ean.slice(STORE_PREFIX.length, 12)) + 1 : 1
}

/** The next free number under this prefix from `ref` on, skipping any already given. */
async function nextFree(tx: Prisma.TransactionClient, prefix: string, ref: number): Promise<{ ean: string; ref: number }> {
  let ean = makeEan13(prefix, ref++)
  while (await tx.retailBarcode.findUnique({ where: { ean }, select: { id: true } })) ean = makeEan13(prefix, ref++)
  return { ean, ref }
}

/**
 * The rows of these style-colour-sizes, with a row made for any that has none — its internal number taken on from
 * the last, with the company row held so two people saving at once never get the same number.
 */
export async function barcodesFor(
  tx: Prisma.TransactionClient,
  skus: Array<{ itemId: string; sizeId: string | null }>,
  userId: string | null,
): Promise<Map<string, { ean: string; mrp: number | null }>> {
  const wanted = [...new Map(skus.map((s) => [skuKey(s.itemId, s.sizeId), s])).values()]
  const out = new Map<string, { ean: string; mrp: number | null }>()
  if (!wanted.length) return out
  const have = await tx.retailBarcode.findMany({
    where: { OR: wanted.map((s) => ({ itemId: s.itemId, sizeId: s.sizeId })) },
    select: { itemId: true, sizeId: true, ean: true, mrp: true },
  })
  for (const b of have) out.set(skuKey(b.itemId, b.sizeId), { ean: b.ean, mrp: b.mrp == null ? null : Number(b.mrp) })
  const missing = wanted.filter((s) => !out.has(skuKey(s.itemId, s.sizeId)))
  if (!missing.length) return out

  if (!(await lockCompany(tx))) return out
  let ref = await nextStoreRef(tx)
  for (const s of missing) {
    const next = await nextFree(tx, STORE_PREFIX, ref)
    ref = next.ref
    await tx.retailBarcode.create({ data: { itemId: s.itemId, sizeId: s.sizeId, ean: next.ean, createdById: userId } })
    out.set(skuKey(s.itemId, s.sizeId), { ean: next.ean, mrp: null })
  }
  return out
}
