/**
 * The sample BOM is the Masters BOM (owner, 16 Dec 2026, part 2): a sample's
 * materials are typed once, in the Masters BOM form, as DRAFT BOMs of its
 * development style. The round's material rows — what to arrange for this
 * sample: how much for its pieces, bought or from the store or sent by the
 * buyer — are built from those BOMs' lines here, the same way on the server
 * and the screen.
 */
import { sameColour, type SampleBomLine, type SampleSpecification } from './sampling'

/** A BOM as the sample reads it: its colours and its lines a piece. */
export interface BomForSample {
  id: string
  version: string
  /** The colours it covers; with `color` empty too, every colour. */
  colors: string[]
  color: string | null
  lines: Array<{
    componentItemId: string
    component: string | null
    departmentId: string | null
    qtyPerUnit: number
    wastagePercent: number
    unitCost: number | null
    /** The item's category, the part when the line names none. */
    categoryName: string | null
    /** A size whose quantity differs from the line's own. */
    sizes: Array<{ sizeId: string; qtyPerUnit: number }>
    /** The BOM colours it is for (21 Dec 2026); none or left out = every colour, a common material. */
    colors?: string[]
  }>
}

/** The colours a BOM covers; none means every colour. */
export function bomColours(b: Pick<BomForSample, 'colors' | 'color'>): string[] {
  if (b.colors.length) return b.colors
  return b.color ? [b.color] : []
}

/**
 * The round's material rows from its BOMs. A BOM covering every colour the
 * round makes gives a row for every colour; otherwise a row for each of its
 * colours the round makes. A row found again (same BOM, material, colour and
 * part) keeps its id and what was set for this sample: where it comes from,
 * a quantity typed by hand and why, and remarks. Its expected rate is the BOM
 * line's, unless the line has none (LD-547).
 */
export function materialsFromBoms(
  spec: Pick<SampleSpecification, 'colours'>,
  boms: BomForSample[],
  previous: SampleBomLine[]
): SampleBomLine[] {
  const made = spec.colours.filter((r) => r.colour.trim() && r.sizes.some((z) => Number(z.qty) > 0)).map((r) => r.colour)
  const taken = new Set<number>()
  const out: SampleBomLine[] = []
  for (const bom of boms) {
    const covers = bomColours(bom)
    const coversAll = !covers.length || made.every((c) => covers.some((x) => sameColour(x, c)))
    const colours: Array<string | null> = coversAll ? [null] : made.filter((c) => covers.some((x) => sameColour(x, c)))
    for (const line of bom.lines) {
      // A line for particular colours (a colour-wise BOM): a row for each of them the round makes, never "every colour".
      const own = (line.colors ?? []).filter((c) => c.trim())
      const lineColours: Array<string | null> = own.length
        ? (coversAll ? made : (colours as string[])).filter((c) => own.some((x) => sameColour(x, c)))
        : colours
      for (const colour of lineColours) {
        const component = line.component?.trim() || line.categoryName?.trim() || 'Material'
        const sizeQty = line.sizes.length ? Object.fromEntries(line.sizes.map((z) => [z.sizeId, Number(z.qtyPerUnit)])) : null
        const same = (p: SampleBomLine) =>
          (p.bomId ?? null) === bom.id &&
          p.itemId === line.componentItemId &&
          p.component.trim().toLowerCase() === component.toLowerCase()
        let at = previous.findIndex(
          (p, i) => !taken.has(i) && same(p) && (p.colour ?? '').toLowerCase() === (colour ?? '').toLowerCase()
        )
        // A round that gains or loses colours turns its "every colour" rows into one-colour
        // rows, or back: still the same rows (LD-547). The first keeps the row; a row it
        // splits into keeps what was set on it, but not a quantity typed for the whole.
        if (at < 0) at = previous.findIndex((p, i) => !taken.has(i) && same(p) && (!p.colour || !colour))
        const split = at < 0 ? previous.find((p) => same(p) && (!p.colour || !colour)) ?? null : null
        const was = at >= 0 ? previous[at] : null
        if (at >= 0) taken.add(at)
        const kept = was ?? split
        // The rate is the BOM line's, so it follows the BOM; one typed here stands only
        // where the BOM line has none (Masters saves a missing rate as 0) (LD-547).
        const bomRate = line.unitCost !== null && Number(line.unitCost) > 0 ? Number(line.unitCost) : null
        out.push({
          ...(was?.id ? { id: was.id } : {}),
          component,
          itemId: line.componentItemId,
          colour,
          departmentId: line.departmentId,
          qtyPerPiece: Number(line.qtyPerUnit),
          wastagePct: Number(line.wastagePercent),
          requiredQty: was?.requiredOverride ? was.requiredQty : 0,
          requiredOverride: was?.requiredOverride ?? false,
          overrideReason: was?.requiredOverride ? was.overrideReason : '',
          source: kept?.source ?? 'PURCHASE',
          estRate: bomRate ?? kept?.estRate ?? null,
          remarks: kept?.remarks ?? '',
          bomId: bom.id,
          sizeQty,
        })
      }
    }
  }
  return out
}
