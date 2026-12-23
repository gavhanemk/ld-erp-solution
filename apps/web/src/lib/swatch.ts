/** A colour's swatch, when its name is one a browser knows: "Sky Blue" → skyblue. */
export function swatchOf(colour: string): string | null {
  const c = colour.trim().toLowerCase().replace(/\s+/g, '')
  if (!c || typeof CSS === 'undefined') return null
  return CSS.supports('color', c) ? c : null
}

/** What a dot shows for a colour no browser knows by name ("Blue Check"): faint stripes. */
export const NO_SWATCH = 'repeating-linear-gradient(45deg, hsl(var(--muted)), hsl(var(--muted)) 2px, transparent 2px, transparent 4px)'
