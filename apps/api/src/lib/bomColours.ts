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
