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
