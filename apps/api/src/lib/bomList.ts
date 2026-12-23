import { AppError } from '../middleware/errorHandler'
import { bomForAnyColour } from './bomColours'

/**
 * The BOM list's search, status and dropdowns as a where — one place, so the
 * Bill of Materials screen and the BOM Register report it exports list the
 * same BOMs.
 */

export const BOM_STATUSES = ['DRAFT', 'APPROVED', 'OBSOLETE']

/** The BOM list's dropdown filters, each a comma list in the query. */
export const BOM_FACETS = ['styles', 'colours', 'brands', 'items', 'priced'] as const
export type BomFacet = (typeof BOM_FACETS)[number]

const listOf = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v.split(',').map((x) => x.trim()).filter(Boolean) : []

/**
 * What the BOM list's search, status and dropdowns ask for, as a where. `skip`
 * leaves one dropdown out, so its own counts say what each of its choices
 * would show with the others as they are.
 */
export function bomListWhere(query: Record<string, unknown>, skip?: BomFacet): Record<string, unknown> {
  const and: Record<string, unknown>[] = []
  if (query.active === 'true') and.push({ isActive: true })
  else if (query.active === 'false') and.push({ isActive: false })
  if (typeof query.styleId === 'string' && query.styleId) and.push({ styleId: query.styleId })
  // A garment type's BOMs (22 Dec 2026): the ones to copy from first.
  if (typeof query.garment === 'string' && query.garment.trim()) and.push({ style: { category: { equals: query.garment.trim(), mode: 'insensitive' } } })
  // A BOM covering several colours (8 Dec 2026) is one of each colour's.
  if (typeof query.color === 'string' && query.color) and.push(bomForAnyColour([query.color]))

  // One status, or several with commas ("DRAFT,APPROVED": the ones in use and on the way).
  if (typeof query.status === 'string' && query.status) {
    const statuses = query.status.toUpperCase().split(',').map((x) => x.trim()).filter(Boolean)
    const wrong = statuses.find((x) => !BOM_STATUSES.includes(x))
    if (wrong || !statuses.length) {
      throw new AppError(`'${query.status}' is not a BOM status. Use one of: ${BOM_STATUSES.join(', ')}.`, 400, 'INVALID_STATUS')
    }
    and.push({ status: statuses.length === 1 ? statuses[0] : { in: statuses } })
  }

  const q = typeof query.q === 'string' ? query.q.trim() : ''
  if (q) {
    and.push({
      OR: [
        { id: { contains: q, mode: 'insensitive' } },
        { version: { contains: q, mode: 'insensitive' } },
        { color: { contains: q, mode: 'insensitive' } },
        { style: { name: { contains: q, mode: 'insensitive' } } },
        { style: { code: { contains: q, mode: 'insensitive' } } },
      ],
    })
  }

  const styles = skip === 'styles' ? [] : listOf(query.styles)
  if (styles.length) and.push({ styleId: { in: styles } })
  const colours = skip === 'colours' ? [] : listOf(query.colours)
  if (colours.length) {
    // "none" is a BOM made before BOMs were per colour.
    const named = colours.filter((c) => c !== 'none')
    // A BOM for several colours (8 Dec 2026) is one of each of them, not only of its first.
    and.push({ OR: [...(named.length ? [bomForAnyColour(named)] : []), ...(colours.includes('none') ? [{ color: null, colors: { isEmpty: true } }] : [])] })
  }
  const brands = skip === 'brands' ? [] : listOf(query.brands)
  if (brands.length) and.push({ style: { brandId: { in: brands } } })
  const items = skip === 'items' ? [] : listOf(query.items)
  if (items.length) and.push({ lines: { some: { componentItemId: { in: items } } } })
  const priced = skip === 'priced' ? [] : listOf(query.priced)
  if (priced.length === 1) and.push({ sellingPrice: priced[0] === 'yes' ? { not: null } : null })

  return and.length ? { AND: and } : {}
}
