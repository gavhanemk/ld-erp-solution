/**
 * The wash-care symbol set and its name rules (5 Dec 2026), in
 * packages/shared/src/washCare.ts — no database, no API:
 *   - 31 symbols, all from the international set (ISO 3758), the 14 the retail
 *     tag has always had among them, in print order;
 *   - an old code (WASH_30) read as its name ("Machine wash 30°");
 *   - a style's names matched to the Wash care list for printing: the list's
 *     spelling and symbol; one of the 14 built in, not in the list, its own
 *     symbol (as an old code or a name); otherwise words;
 *   - each symbol printed once, in the standard order; no-symbol ones as words.
 *
 * From the repo root:  npx tsx tools/check-wash-care-symbols.ts
 */
import {
  OLD_WASH_CARE,
  WASH_SYMBOLS,
  isWashSymbol,
  printSymbols,
  printWords,
  washCareLines,
  washCareName,
} from '../packages/shared/src/washCare'
import * as shared from '../packages/shared/src/washCare'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Today's 14, in the order the retail tag has always printed them. */
const TODAY = [
  ['WASH_30', 'Machine wash 30°'],
  ['WASH_40', 'Machine wash 40°'],
  ['HAND_WASH', 'Hand wash'],
  ['NO_WASH', 'Do not wash'],
  ['NO_BLEACH', 'Do not bleach'],
  ['TUMBLE_LOW', 'Tumble dry low'],
  ['NO_TUMBLE', 'Do not tumble dry'],
  ['LINE_DRY', 'Line dry'],
  ['DRY_SHADE', 'Dry in shade'],
  ['IRON_LOW', 'Iron low'],
  ['IRON_MED', 'Iron medium'],
  ['NO_IRON', 'Do not iron'],
  ['DRY_CLEAN', 'Dry clean'],
  ['NO_DRY_CLEAN', 'Do not dry clean'],
] as const

// ── The set ──
const keys = WASH_SYMBOLS.map((s) => s.key)
check('31 symbols', WASH_SYMBOLS.length === 31, WASH_SYMBOLS.length)
check('…only the international (ISO 3758) ones: no "Do not wring", which only the American set has', !keys.includes('NO_WRING'), keys)
check('…each key once', new Set(keys).size === keys.length)
check('…each with a description', WASH_SYMBOLS.every((s) => s.label.trim().length > 0))
const at = TODAY.map(([k]) => keys.indexOf(k))
check("today's 14 are all in it", at.every((i) => i >= 0), TODAY.filter(([k]) => !keys.includes(k)))
check("…in the order they have always printed", at.every((i, n) => n === 0 || i > at[n - 1]), at)
check("…each under its built-in name", TODAY.every(([k, name]) => WASH_SYMBOLS.find((s) => s.key === k)?.label === name))
check('the 14 old codes map to their names', same(Object.entries(OLD_WASH_CARE), TODAY.map(([k, n]) => [k, n])), OLD_WASH_CARE)

// ── Names ──
check("an old code reads as its name", washCareName('WASH_30') === 'Machine wash 30°', washCareName('WASH_30'))
check('a name is kept, trimmed', washCareName('  Do not wring ') === 'Do not wring', washCareName('  Do not wring '))
check('a symbol key is known', isWashSymbol('DRY_FLAT') && !isWashSymbol('nope') && !isWashSymbol(null))

// ── Matching a style's wash care to the list, for the tag ──
const thirty = { label: 'Machine wash 30°', behavesAs: 'WASH_30' }
check(
  'an old code with an empty list still prints its symbol',
  same(washCareLines(['WASH_30'], []), [{ label: 'Machine wash 30°', symbol: 'WASH_30' }]),
  washCareLines(['WASH_30'], []),
)
check(
  "a name in other capitals takes the list's spelling and symbol",
  same(washCareLines(['machine WASH 30°'], [thirty]), [{ label: 'Machine wash 30°', symbol: 'WASH_30' }]),
  washCareLines(['machine WASH 30°'], [thirty]),
)
check(
  'an option with no symbol prints as words',
  washCareLines(['Wash inside out'], [{ label: 'Wash inside out', behavesAs: null }])[0]?.symbol === null,
)
check(
  'a name the list does not have prints as words',
  same(washCareLines(['Unknown thing'], []), [{ label: 'Unknown thing', symbol: null }]),
  washCareLines(['Unknown thing'], []),
)
// A style saved after the deploy but before the migration: its codes became the built-in names.
check(
  'a built-in name with the list still empty prints its symbol, in the built-in spelling',
  same(washCareLines(['Machine wash 30°', '  do NOT iron '], []), [
    { label: 'Machine wash 30°', symbol: 'WASH_30' },
    { label: 'Do not iron', symbol: 'NO_IRON' },
  ]),
  washCareLines(['Machine wash 30°', '  do NOT iron '], []),
)
check(
  '…but a list option of that name wins, even with no symbol',
  same(washCareLines(['Machine wash 30°'], [{ label: 'Machine wash 30°', behavesAs: null }]), [{ label: 'Machine wash 30°', symbol: null }]),
  washCareLines(['Machine wash 30°'], [{ label: 'Machine wash 30°', behavesAs: null }]),
)
const builtInSymbol = (shared as Record<string, any>).builtInSymbol
check(
  'builtInSymbol: a built-in name or old code gives its symbol, anything else none',
  typeof builtInSymbol === 'function' && builtInSymbol('  do NOT iron ') === 'NO_IRON' && builtInSymbol('WASH_30') === 'WASH_30' && builtInSymbol('Inside out') === null,
)
check(
  'the same wash care twice (old code and name) is one line',
  washCareLines(['WASH_30', 'Machine wash 30°'], [thirty]).length === 1,
  washCareLines(['WASH_30', 'Machine wash 30°'], [thirty]),
)

// ── What prints ──
const lines = [
  { label: 'Do not iron', symbol: 'NO_IRON' },
  { label: 'Machine wash 30°', symbol: 'WASH_30' },
  { label: 'Cold wash', symbol: 'WASH_30' },
]
check('each symbol once, in the standard order', same(printSymbols(lines), ['WASH_30', 'NO_IRON']), printSymbols(lines))
check(
  'the no-symbol ones as words, in their order',
  same(
    printWords([
      { label: 'A', symbol: null },
      { label: 'B', symbol: 'WASH_30' },
      { label: 'C', symbol: null },
    ]),
    ['A', 'C'],
  ),
)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
