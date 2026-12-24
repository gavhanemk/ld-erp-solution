import type { Prisma } from '@prisma/client'
import { formatDocumentNumber, nextDocumentNumber, peekDocumentNumber } from './docNumber'
import { numbersInUse } from './numberSeries'

/**
 * Brand-wise numbering (the owner's rules, 30 Nov 2026).
 *
 * Sales orders, quotations and manufacturing orders print the brand's own
 * document prefix in place of the series' — LDC-2627-0001, VHA-2627-0002,
 * STI-2627-0003 — while the running number stays the one count per document
 * type and financial year, shared by every brand. So a number is never issued
 * twice, whichever brand takes it.
 *
 * - The prefix is the brand's "Document prefix" (Brands master), else its
 *   brand code. A document with no brand takes the default brand's.
 * - While a sales order or quotation is a draft (an MO: not yet released), its
 *   prefix follows a change of brand and the running number stays. After
 *   that the number is fixed.
 * - Numbers issued before this keep their SO- / QT- / MO- form.
 */
export const BRAND_NUMBERED = new Set(['SO', 'QT', 'MO'])

/**
 * A document prefix: at most 4 letters (24 Dec 2026, the owner), so an MO number — LDCM-2627-MO0001, the longest
 * a brand numbers — stays within the 16 characters a document number may have.
 */
export const DOC_PREFIX_PATTERN = /^[A-Z]{1,4}$/
/** Said wherever a prefix is refused. */
export const DOC_PREFIX_RULE = 'A document prefix is at most 4 letters (such as LDCM), so an MO number like LDCM-2627-MO0001 stays within 16 characters.'

/**
 * A manufacturing order's own number carries "MO" straight before its
 * running part — LDC-2627-MO0170 — so it reads apart from a sales order's or
 * quotation's at a glance, which otherwise take the exact same shape under the
 * same brand and year (the owner, 16 Dec 2026). Nothing for any other type.
 */
export const docInfix = (docType: string): string | undefined => (docType === 'MO' ? 'MO' : undefined)

/** The prefix a brand's documents carry; the default brand's when none is given. */
export async function brandDocPrefix(tx: Prisma.TransactionClient, brandId: string | null | undefined): Promise<string | null> {
  const select = { docPrefix: true, code: true } as const
  const brand =
    (brandId ? await tx.brand.findUnique({ where: { id: brandId }, select }) : null) ??
    (await tx.brand.findFirst({ where: { isDefault: true }, select }))
  if (!brand) return null
  if (brand.docPrefix) return brand.docPrefix
  const code = (brand.code ?? '').toUpperCase()
  return DOC_PREFIX_PATTERN.test(code) ? code : null
}

/** The next number of a brand-numbered document: the brand's prefix on the shared count. */
export async function nextBrandDocumentNumber(
  tx: Prisma.TransactionClient,
  docType: string,
  brandId: string | null | undefined,
  documentDate: Date = new Date(),
): Promise<string> {
  const prefix = await brandDocPrefix(tx, brandId)
  return nextDocumentNumber(tx, docType, documentDate, { ...(prefix ? { prefix } : {}), infix: docInfix(docType) })
}

/** The number the next brand-numbered document will take, as a preview: nothing is taken (lib/docNumber). */
export async function peekBrandDocumentNumber(
  tx: Prisma.TransactionClient,
  docType: string,
  brandId: string | null | undefined,
  documentDate: Date = new Date(),
): Promise<string | null> {
  const prefix = await brandDocPrefix(tx, brandId)
  return peekDocumentNumber(tx, docType, documentDate, { ...(prefix ? { prefix } : {}), infix: docInfix(docType) })
}

/** The number with another prefix: everything before the first separator is swapped. */
export const withPrefix = (number: string, prefix: string) => number.replace(/^[A-Za-z0-9]+(?=[-/])/, prefix)

/** The number without its prefix — "2627-0042" from LDC-2627-0042 or MO-2627-0042. */
export const runningPart = (number: string) => number.replace(/^[A-Za-z0-9]+[-/]/, '')

/**
 * A draft's number for its new brand: the same running number under the new
 * brand's prefix. Kept as it is when nothing changes or (should it ever
 * happen) another document already carries the new form.
 */
export async function rebrandedNumber(
  tx: Prisma.TransactionClient,
  docType: string,
  number: string,
  brandId: string | null | undefined,
): Promise<string> {
  const prefix = await brandDocPrefix(tx, brandId)
  if (!prefix) return number
  const next = withPrefix(number, prefix)
  if (next === number) return number
  return (await numbersInUse(tx, docType, [next])).length ? number : next
}

/**
 * Manufacturing orders still in draft, moved to a brand (their own edit, or
 * their sales order's), take its prefix. A released one keeps its number:
 * its job cards, bundles and stickers may carry it by then.
 */
export async function rebrandDraftMos(
  tx: Prisma.TransactionClient,
  where: { id?: string; soId?: string },
  brandId: string | null | undefined,
): Promise<void> {
  const mos = await tx.manufacturingOrder.findMany({ where: { ...where, status: 'DRAFT' }, select: { id: true, moNumber: true } })
  for (const mo of mos) {
    const moNumber = await rebrandedNumber(tx, 'MO', mo.moNumber, brandId)
    if (moNumber !== mo.moNumber) await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { moNumber } })
  }
}

/** The prefixes our own brands in use number under, the default brand's first. */
export async function ownBrandPrefixes(tx: Prisma.TransactionClient): Promise<string[]> {
  const brands = await tx.brand.findMany({
    where: { type: { not: 'CUSTOM' }, isActive: true },
    select: { docPrefix: true, code: true },
    orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
  })
  const out: string[] = []
  for (const b of brands) {
    const p = b.docPrefix ?? ((b.code ?? '').toUpperCase() || null)
    if (p && DOC_PREFIX_PATTERN.test(p) && !out.includes(p)) out.push(p)
  }
  return out
}

/**
 * Every form a running number of a brand-numbered series can take — under
 * each brand's prefix and the series' own — so Settings can check a number is
 * not on any document before the count is moved back.
 */
export async function brandNumberForms(tx: Prisma.TransactionClient, seriesPrefix: string): Promise<string[]> {
  const brands = await tx.brand.findMany({ where: { type: { not: 'CUSTOM' } }, select: { docPrefix: true, code: true } })
  const prefixes = new Set([seriesPrefix])
  for (const b of brands) {
    if (b.docPrefix) prefixes.add(b.docPrefix)
    const code = (b.code ?? '').toUpperCase()
    if (DOC_PREFIX_PATTERN.test(code)) prefixes.add(code)
  }
  return [...prefixes]
}

/**
 * After the newest document of a brand-numbered series is deleted for good
 * (MO, 16 Dec 2026): as `stepBackDocumentNumber`, but a running number counts
 * as held under any brand's prefix — LDC-2627-0041 holds 0041 for every
 * brand. Deleting LDC-2627-0042, the newest, makes 0042 the next number,
 * under whichever brand takes it. A number from the middle stays a gap.
 * Returns whether the count moved.
 */
export async function stepBackBrandDocumentNumber(tx: Prisma.TransactionClient, docType: string, number: string): Promise<boolean> {
  for (const s of await tx.numberSeries.findMany({ where: { docType } })) {
    if (s.lastNumber < 1) continue
    const prefixes = await brandNumberForms(tx, s.prefix)
    // Every form running number k takes: under each brand's prefix and the series' own.
    const formsOf = (k: number) => prefixes.map((prefix) => formatDocumentNumber({ ...s, prefix, lastNumber: k, infix: docInfix(docType) }))
    if (!formsOf(s.lastNumber).includes(number)) continue
    await tx.$queryRaw`SELECT id FROM ld_erp.number_series WHERE id = ${s.id} FOR UPDATE`
    const locked = await tx.numberSeries.findUniqueOrThrow({ where: { id: s.id } })
    // A document saved a moment ago has moved the count on: this one is a gap now.
    if (locked.lastNumber !== s.lastNumber) return false
    let last = locked.reuseFloor
    for (let top = locked.lastNumber - 1; top > locked.reuseFloor; top -= 1000) {
      const ks = Array.from({ length: Math.min(1000, top - locked.reuseFloor) }, (_, i) => top - i)
      const held = new Set(await numbersInUse(tx, docType, ks.flatMap(formsOf)))
      const k = ks.find((k) => formsOf(k).some((f) => held.has(f)))
      if (k !== undefined) {
        last = k
        break
      }
    }
    await tx.numberSeries.update({ where: { id: locked.id }, data: { lastNumber: last } })
    return true
  }
  return false
}
