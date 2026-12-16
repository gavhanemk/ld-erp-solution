/**
 * The print links for an opening entry's bundle stickers, order by order. No
 * imports, so a check can build them exactly as the screen does.
 *
 * An entry's bundles on an order all hang off the opening cut records it made
 * there (one per line), and those records hold nothing else: the link names
 * them, and stays short however many bundles there are (`cutting=a,b`, read by
 * the stickers endpoint as a list). Only when the records are not known does
 * it name the bundles themselves, at most IDS_PER_LINK to a link, so no
 * address grows past about 4 KB — servers refuse much longer ones.
 */
export const IDS_PER_LINK = 100

export function stickerLinks(mo: { id: string; cuttings?: string[] }, bundleIds: string[]): string[] {
  if (mo.cuttings?.length) return [`/print/bundles?mo=${mo.id}&cutting=${mo.cuttings.join(',')}`]
  const links: string[] = []
  for (let i = 0; i < bundleIds.length; i += IDS_PER_LINK) links.push(`/print/bundles?mo=${mo.id}&ids=${bundleIds.slice(i, i + IDS_PER_LINK).join(',')}`)
  return links
}
