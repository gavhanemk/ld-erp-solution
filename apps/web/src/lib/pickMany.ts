/**
 * Picking many at once in a colour (or any parameter) list (26 Dec 2026, the owner: "make selection of colour
 * more user friendly"): a pasted list from Excel or WhatsApp, matched by name or code, and the ones used most.
 */

/** A name as matched: lower case, no spaces ("Navy Blue" and "NAVYBLUE" are one). */
export const normName = (s: string): string => s.toLowerCase().replace(/\s+/g, '')

const SEPARATOR = /[,;\t\n\r]+/

/** Whether typed or pasted text is a list (it has a comma, semicolon, tab or new line). */
export const hasSeparator = (text: string): boolean => SEPARATOR.test(text)

/** A pasted list as its words: split on commas, semicolons, tabs and new lines, trimmed, each once. */
export function splitPasted(text: string): string[] {
  const out: string[] = []
  for (const w of text.split(SEPARATOR)) {
    const t = w.trim()
    if (t && !out.some((x) => normName(x) === normName(t))) out.push(t)
  }
  return out
}

/** The options a list of words names, by name or code, each once; and the words that name none. */
export function matchPasted<T extends { name: string; code?: string | null }>(words: string[], options: T[]): { found: T[]; missing: string[] } {
  const found: T[] = []
  const missing: string[] = []
  for (const w of words) {
    const k = normName(w)
    const hit = options.find((o) => normName(o.name) === k) ?? options.find((o) => !!o.code && normName(o.code) === k)
    if (!hit) missing.push(w)
    else if (!found.includes(hit)) found.push(hit)
  }
  return { found, missing }
}

/** The ones used most, most first: only for a long list, only those used at all. */
export function usedMost<T extends { id: string }>(options: T[], usage: Record<string, number> | null | undefined, n = 8, min = 12): T[] {
  if (!usage || options.length <= min) return []
  return options
    .filter((o) => (usage[o.id] ?? 0) > 0)
    .sort((a, b) => (usage[b.id] ?? 0) - (usage[a.id] ?? 0))
    .slice(0, n)
}
