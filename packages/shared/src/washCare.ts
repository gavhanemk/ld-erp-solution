/*
 * Wash care (5 Dec 2026, the owner): the options are kept in Masters →
 * Dropdown Lists → Wash care, each with a name and one of the symbols below,
 * or none. A style keeps the names; the retail tag prints each name's symbol,
 * and a name with no symbol as words.
 *
 * The symbols are the international care-label ones (ISO 3758), drawn on the
 * web side (components/packages/WashCare.tsx); none from the American set
 * only, such as "Do not wring", which prints as words. This list's order is
 * the order they print in: wash, bleach, dry, iron, dry clean.
 */

export type WashSymbolGroup = 'Washing' | 'Bleaching' | 'Tumble drying' | 'Natural drying' | 'Ironing' | 'Dry cleaning'

export const WASH_SYMBOLS: ReadonlyArray<{ key: string; label: string; group: WashSymbolGroup }> = [
  { key: 'WASH_30', label: 'Machine wash 30°', group: 'Washing' },
  { key: 'WASH_30_GENTLE', label: 'Gentle wash 30°', group: 'Washing' },
  { key: 'WASH_30_VERY_GENTLE', label: 'Very gentle wash 30°', group: 'Washing' },
  { key: 'WASH_40', label: 'Machine wash 40°', group: 'Washing' },
  { key: 'WASH_40_GENTLE', label: 'Gentle wash 40°', group: 'Washing' },
  { key: 'WASH_50', label: 'Machine wash 50°', group: 'Washing' },
  { key: 'WASH_60', label: 'Machine wash 60°', group: 'Washing' },
  { key: 'WASH_95', label: 'Machine wash 95°', group: 'Washing' },
  { key: 'HAND_WASH', label: 'Hand wash', group: 'Washing' },
  { key: 'NO_WASH', label: 'Do not wash', group: 'Washing' },
  { key: 'BLEACH_ANY', label: 'Any bleach', group: 'Bleaching' },
  { key: 'BLEACH_NON_CHLORINE', label: 'Non-chlorine bleach only', group: 'Bleaching' },
  { key: 'NO_BLEACH', label: 'Do not bleach', group: 'Bleaching' },
  { key: 'TUMBLE_LOW', label: 'Tumble dry low', group: 'Tumble drying' },
  { key: 'TUMBLE_NORMAL', label: 'Tumble dry normal', group: 'Tumble drying' },
  { key: 'NO_TUMBLE', label: 'Do not tumble dry', group: 'Tumble drying' },
  { key: 'LINE_DRY', label: 'Line dry', group: 'Natural drying' },
  { key: 'DRIP_DRY', label: 'Drip dry', group: 'Natural drying' },
  { key: 'DRY_FLAT', label: 'Dry flat', group: 'Natural drying' },
  { key: 'DRY_SHADE', label: 'Dry in shade', group: 'Natural drying' },
  { key: 'IRON_LOW', label: 'Iron low', group: 'Ironing' },
  { key: 'IRON_MED', label: 'Iron medium', group: 'Ironing' },
  { key: 'IRON_HIGH', label: 'Iron high', group: 'Ironing' },
  { key: 'NO_STEAM', label: 'No steam', group: 'Ironing' },
  { key: 'NO_IRON', label: 'Do not iron', group: 'Ironing' },
  { key: 'DRY_CLEAN', label: 'Dry clean', group: 'Dry cleaning' },
  { key: 'DRY_CLEAN_F', label: 'Dry clean (F)', group: 'Dry cleaning' },
  { key: 'DRY_CLEAN_GENTLE', label: 'Gentle dry clean', group: 'Dry cleaning' },
  { key: 'NO_DRY_CLEAN', label: 'Do not dry clean', group: 'Dry cleaning' },
  { key: 'WET_CLEAN', label: 'Wet clean', group: 'Dry cleaning' },
  { key: 'NO_WET_CLEAN', label: 'Do not wet clean', group: 'Dry cleaning' },
]

const ORDER = new Map(WASH_SYMBOLS.map((s, i) => [s.key, i]))

/** Whether this is one of the symbols above. */
export const isWashSymbol = (key: unknown): key is string => typeof key === 'string' && ORDER.has(key)

/**
 * The 14 the style form had before the master, as codes a style saved then
 * still holds (WASH_30), and the name each became in the list.
 */
export const OLD_WASH_CARE: Readonly<Record<string, string>> = {
  WASH_30: 'Machine wash 30°',
  WASH_40: 'Machine wash 40°',
  HAND_WASH: 'Hand wash',
  NO_WASH: 'Do not wash',
  NO_BLEACH: 'Do not bleach',
  TUMBLE_LOW: 'Tumble dry low',
  NO_TUMBLE: 'Do not tumble dry',
  LINE_DRY: 'Line dry',
  DRY_SHADE: 'Dry in shade',
  IRON_LOW: 'Iron low',
  IRON_MED: 'Iron medium',
  NO_IRON: 'Do not iron',
  DRY_CLEAN: 'Dry clean',
  NO_DRY_CLEAN: 'Do not dry clean',
}

const isOldCode = (entry: string) => Object.prototype.hasOwnProperty.call(OLD_WASH_CARE, entry)

/** A style's wash care entry as a name: an old code as the name it became, anything else trimmed. */
export const washCareName = (entry: string) => {
  const t = String(entry ?? '').trim()
  return isOldCode(t) ? OLD_WASH_CARE[t] : t
}

/** Capitals and extra spaces ignored: "Do not  wring" and "DO NOT WRING" are one name. */
export const washKey = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

// The 14 built-in names, by key, to their old codes.
const BUILT_IN = new Map(Object.entries(OLD_WASH_CARE).map(([code, name]) => [washKey(name), code]))

/**
 * The symbol a built-in wash care always had, from its old code or its name
 * (any capitals), or null. A style saved after the deploy but before the
 * migration holds the names with no list yet to give their symbols.
 */
export const builtInSymbol = (entry: string): string | null => {
  const t = String(entry ?? '').trim()
  return isOldCode(t) ? t : (BUILT_IN.get(washKey(t)) ?? null)
}

/** One wash care as the tag prints it: its symbol, or its name as words. */
export type WashLine = { label: string; symbol: string | null }

/**
 * A style's wash care matched to the Wash care list, for printing: the list's
 * spelling and symbol; one of the 14 built in, not in the list (a database not
 * yet migrated), its built-in spelling and symbol, as an old code or a name;
 * anything else prints as words. Once each.
 */
export function washCareLines(entries: string[], options: Array<{ label: string; behavesAs: string | null }>): WashLine[] {
  const byKey = new Map(options.map((o) => [washKey(o.label), o]))
  const out: WashLine[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const name = washCareName(entry)
    const key = washKey(name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const option = byKey.get(key)
    if (option) out.push({ label: option.label, symbol: isWashSymbol(option.behavesAs) ? option.behavesAs : null })
    else {
      const builtIn = builtInSymbol(entry)
      out.push(builtIn ? { label: OLD_WASH_CARE[builtIn], symbol: builtIn } : { label: name, symbol: null })
    }
  }
  return out
}

/** The symbols to print: each once, in the standard order. */
export const printSymbols = (lines: WashLine[]) =>
  [...new Set(lines.map((l) => l.symbol).filter(isWashSymbol))].sort((a, b) => ORDER.get(a)! - ORDER.get(b)!)

/** The wash care with no symbol, printed as words, in the order given. */
export const printWords = (lines: WashLine[]) => lines.filter((l) => !l.symbol).map((l) => l.label)
