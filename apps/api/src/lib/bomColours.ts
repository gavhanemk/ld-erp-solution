/**
 * The colours a BOM is for (8 Dec 2026, the owner: one BOM for every colour of
 * the style ticked on it, not a BOM per colour). BOM.colors lists them; BOM.color
 * keeps the first, as every BOM before had just one. One rule for "is this the
 * BOM for that colour", used wherever a BOM is looked up by colour.
 */

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

/** Whether a BOM is for this colour: one of its colours, or its one colour. */
export function bomCovers(b: { color?: string | null; colors?: string[] | null }, colour: string | null | undefined): boolean {
  const want = key(colour)
  if (!want) return false
  return (b.colors ?? []).some((c) => key(c) === want) || key(b.color) === want
}

/** A BOM with no colour at all: made before colour was recorded, for any colour of its style. */
export function bomColourless(b: { color?: string | null; colors?: string[] | null }): boolean {
  return !key(b.color) && !(b.colors ?? []).some((c) => key(c))
}

/** The colours a BOM is for, each once, its first colour first. */
export function bomColoursOf(b: { color?: string | null; colors?: string[] | null }): string[] {
  const out: string[] = []
  for (const c of [b.color ?? '', ...(b.colors ?? [])]) {
    if (key(c) && !out.some((x) => key(x) === key(c))) out.push(c.trim())
  }
  return out
}

/** A database filter: the BOMs for any of these colours. */
export function bomForAnyColour(colours: string[]) {
  return { OR: [{ color: { in: colours } }, { colors: { hasSome: colours } }] }
}

/*
 * A BOM line's colours (21 Dec 2026, the owner: one style BOM with common
 * materials and colour-wise ones). A line with no colours of its own is
 * common — every colour of its BOM, as every line was before; one with
 * colours is only theirs. A colour's materials are the common lines plus its
 * own. One rule, used wherever BOM lines are read for a colour: always with
 * the order line's colour, never the BOM's list (approving a newer BOM may
 * move a colour off an older one; its lines stay as they were).
 */

/** Whether a BOM line is for this colour: a common line, or one naming it. */
export function lineForColour(line: { colors?: string[] | null }, colour: string | null | undefined): boolean {
  const own = (line.colors ?? []).filter((c) => key(c))
  if (!own.length) return true
  const want = key(colour)
  return !!want && own.some((c) => key(c) === want)
}

/** This colour's lines of a BOM: its common ones and its own. */
export function linesForColour<L extends { colors?: string[] | null }>(lines: L[], colour: string | null | undefined): L[] {
  return lines.filter((l) => lineForColour(l, colour))
}

/** Whether any line is for particular colours: a BOM whose materials differ by colour. */
export function bomByColour(lines: Array<{ colors?: string[] | null }>): boolean {
  return lines.some((l) => (l.colors ?? []).some((c) => key(c)))
}

/**
 * A line's colours as they are saved: each one of the BOM's colours, in the
 * BOM's spelling, once. Every colour ticked is the same as none — a common
 * line — so it is saved as none. `unknown` lists any that are not the BOM's.
 */
export function lineColoursFor(given: string[] | null | undefined, bomColours: string[]): { colors: string[]; unknown: string[] } {
  const out: string[] = []
  const unknown: string[] = []
  for (const c of given ?? []) {
    if (!key(c)) continue
    const match = bomColours.find((b) => key(b) === key(c))
    if (!match) unknown.push(c.trim())
    else if (!out.some((x) => key(x) === key(match))) out.push(match)
  }
  const all = bomColours.length > 0 && bomColours.every((b) => out.some((x) => key(x) === key(b)))
  return { colors: all ? [] : out, unknown }
}

/** Whether two lines' colours overlap: a common line overlaps every line; two colour lists when they share a colour. */
export function coloursOverlap(a: { colors?: string[] | null }, b: { colors?: string[] | null }): boolean {
  const x = (a.colors ?? []).filter((c) => key(c))
  const y = (b.colors ?? []).filter((c) => key(c))
  if (!x.length || !y.length) return true
  return x.some((c) => y.some((d) => key(c) === key(d)))
}

/** One colour's own figures on a colour-wise BOM (bom_colour_costs). */
type ColourFigures = { colour: string; materialCost?: unknown; costPerPiece?: unknown; marginPercent?: unknown; sellingPrice?: unknown }

const money = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))

/**
 * A BOM's figures for one colour (21 Dec 2026), wherever a cost or a price is
 * read from a BOM for an order line, an item or a challan: a colour-wise BOM's
 * own row for that colour — its material, its cost a piece — and its own price
 * when it is priced by colour, else the BOM's one price. A BOM whose lines are
 * all common has no rows, and one set of figures for every colour, as always.
 */
export function bomFiguresFor(
  bom: { totalCost?: unknown; costPerPiece?: unknown; sellingPrice?: unknown; marginPercent?: unknown; colourCosts?: ColourFigures[] | null },
  colour: string | null | undefined,
) {
  const row = key(colour) ? (bom.colourCosts ?? []).find((c) => key(c.colour) === key(colour)) : undefined
  const ownPrice = row ? money(row.sellingPrice) : null
  return {
    material: row ? money(row.materialCost) : money(bom.totalCost),
    cost: row ? money(row.costPerPiece) : money(bom.costPerPiece),
    price: ownPrice ?? money(bom.sellingPrice),
    margin: ownPrice != null ? money(row!.marginPercent) : money(bom.marginPercent),
    /** Whether these are the colour's own figures, not the BOM's. */
    byColour: !!row,
  }
}

/** What a reader selects of a BOM's colour rows for bomFiguresFor. */
export const COLOUR_FIGURES = { select: { colour: true, materialCost: true, costPerPiece: true, marginPercent: true, sellingPrice: true } } as const

/**
 * The colour an item is (21 Dec 2026): its own colour, else one of these
 * colours its name ends with — "Cotton Twill 2/60s — Beige" is Beige, though
 * it was made before items had a colour of their own. Null when neither says.
 */
export function itemColourAmong(item: { name: string; color?: string | null }, colours: string[]): string | null {
  if (key(item.color)) return item.color!.trim()
  const tail = item.name.split(/\s[—–-]\s/).pop()
  return colours.find((c) => key(c) === key(tail)) ?? null
}

/**
 * A colour's line whose item is another of the BOM's colours — Beige twill on
 * Navy's line — and not marked a contrast: that colour would be planned and cut
 * from the wrong fabric. Common lines are not looked at (they are every colour's).
 */
export function wrongColourLines<L extends { colors?: string[] | null; contrast?: boolean | null }>(
  lines: L[],
  itemOf: (l: L) => { name: string; color?: string | null } | null | undefined,
  bomColours: string[],
) {
  return lines.flatMap((l) => {
    const own = (l.colors ?? []).filter((c) => key(c))
    const it = itemOf(l)
    if (!own.length || l.contrast || !it) return []
    const itemColour = itemColourAmong(it, bomColours)
    // Only another of this BOM's colours is a slip. A colour the BOM is not for (a Blue check on Lavender) is a
    // warning on the screen, not a refusal: a fabric's colour can be named apart from the garment's.
    const onBom = !!itemColour && bomColours.some((c) => key(c) === key(itemColour))
    const off = onBom ? own.filter((c) => key(c) !== key(itemColour)) : []
    return off.length ? [{ line: l, itemColour: itemColour!, colours: off }] : []
  })
}
