/*
 * Colours and sizes as combinations (2 Dec 2026): the pure working-out the
 * colour × size matrix (VariantMatrix), the item form's pickers and the
 * Variants window share. A combination is one cell — { [colourId]: blackId,
 * [sizeId]: size18Id } — and is made exactly as ticked, never multiplied out
 * with the others (the owner: "allow users to select individual colour-size
 * combinations instead of forcing all combinations").
 */

export interface Value {
  id: string
  name: string
  code: string
}
export interface Parameter {
  id: string
  code: string
  name: string
  values: Value[]
}
/** A variant a parent has: its code, whether it is switched on, and its value of each parameter. */
export interface HeldVariant {
  id: string
  code: string
  isActive: boolean
  values: Record<string, Value>
}
/** One cell: a value id for each parameter, by parameter id. */
export type Combination = Record<string, string>

/**
 * What a Save on the matrix asks for (2 Dec 2026): the new cells to make, and
 * the variants it has to switch off (unticked) or back on (ticked again), by
 * id. Nothing is ever removed.
 */
export interface VariantChanges {
  add: Combination[]
  off: string[]
  on: string[]
  /**
   * A colour or size given to the variants it has (2 Dec 2026: BUT-001 made by
   * size only, then needed colours too), { parameterId: valueId }: the one
   * value they are of a parameter they had none of. Sent as `extend` from the
   * Variants window, `variantExtend` from Edit Item.
   */
  extend?: Record<string, string>
  /**
   * An item with stock of its own given colours on Edit (21 Dec 2026): the
   * colour (and size) it itself is, { parameterId: valueId }. It stays as it
   * is, as that one, under a new item; the cells in `add` are made beside it.
   * Sent as `variantAdopt`.
   */
  adopt?: Record<string, string>
}
export const NO_CHANGES: VariantChanges = { add: [], off: [], on: [] }
export const hasChanges = (c: VariantChanges) => c.add.length + c.off.length + c.on.length + Object.keys(c.extend ?? {}).length + Object.keys(c.adopt ?? {}).length > 0

/**
 * A name without a colour's (or size's) name on the end, as the server names
 * the new item an item is kept under (lib/itemMaster withoutColour): "Cotton
 * Oxford 20s — Navy" less Navy is "Cotton Oxford 20s". Kept when it does not
 * end in it.
 */
export function withoutValueName(name: string, value: string): string {
  const c = value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!c) return name
  const plain = name.replace(new RegExp(`\\s*[-–—_/]?\\s*\\(?\\s*${c}\\s*\\)?\\s*$`, 'i'), '').trim()
  return plain || name
}
/** A form's value as changes: anything else is none. A bare list is new cells only. */
export function changesIn(value: unknown): VariantChanges {
  const ids = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
  const combos = (x: unknown) => (Array.isArray(x) ? x.filter((c): c is Combination => Boolean(c) && typeof c === 'object' && !Array.isArray(c)) : [])
  if (Array.isArray(value)) return { ...NO_CHANGES, add: combos(value) }
  if (!value || typeof value !== 'object') return NO_CHANGES
  const v = value as Record<string, unknown>
  const picks = (x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0))
      : {}
  const extend = picks(v.extend)
  const adopt = picks(v.adopt)
  return { add: combos(v.add), off: ids(v.off), on: ids(v.on), ...(Object.keys(extend).length ? { extend } : {}), ...(Object.keys(adopt).length ? { adopt } : {}) }
}

/**
 * A parent's variants as they will be once given the colour or size picked
 * (`extend`): the parameters they go by then, in its category's order, and
 * each variant with that value and its code made again as the server makes it
 * (BUT-001/14L → BUT-001/WH-14L; a code changed by hand stays). With nothing
 * picked, the parameters they go by now and the variants as they are.
 */
export function extendedShape(parentCode: string, parameters: Parameter[], variants: HeldVariant[], extend: Record<string, string> = {}) {
  const goBy = parameters.filter((p) => extend[p.id] || variants.some((v) => v.values[p.id]))
  const picked = parameters.filter((p) => extend[p.id] && p.values.some((x) => x.id === extend[p.id]))
  if (!picked.length) return { goBy, variants }
  const codeOf = (values: Record<string, Value>) => `${parentCode}/${parameters.filter((p) => values[p.id]).map((p) => values[p.id].code).join('-')}`
  return {
    goBy,
    variants: variants.map((v) => {
      const values = { ...v.values }
      for (const p of picked) values[p.id] = p.values.find((x) => x.id === extend[p.id])!
      return { ...v, values, code: v.code === codeOf(v.values) ? codeOf(values) : v.code }
    }),
  }
}

/** How many new codes a preview line names before it says "and N more". */
export const PREVIEW_CODES = 12

/** A variant's values as one key, in its parameters' order: how a combination is known to be made already. */
export const valuesKey = (values: Record<string, { id: string } | undefined>, used: Parameter[]) => used.map((p) => values[p.id]?.id).join('+')

/** A combination's key, the same way. */
export const comboKey = (combo: Combination, used: Parameter[]) => used.map((p) => combo[p.id]).join('+')

/** A parameter's values as shown: the master's, then any a parent's variants hold that are switched off there, then any added since. */
export function valuesOf(p: Parameter, variants: HeldVariant[], extra: Value[] = []): Value[] {
  const out = [...p.values]
  for (const v of [...variants.map((x) => x.values[p.id]).filter((x): x is Value => Boolean(x)), ...extra]) if (!out.some((x) => x.id === v.id)) out.push(v)
  return out
}

/**
 * The combinations of the values ticked, parameter by parameter (two colours
 * × three sizes = six): what a list of chips means once every parameter has
 * one ticked. Nothing while one has none.
 */
export function cartesian(used: Parameter[], ticked: Record<string, string[]>): Combination[] {
  if (!used.length || used.some((p) => !(ticked[p.id] ?? []).length)) return []
  let out: Combination[] = [{}]
  for (const p of used) out = out.flatMap((c) => (ticked[p.id] ?? []).map((id) => ({ ...c, [p.id]: id })))
  return out
}

/**
 * The new variants the combinations ticked make, coded as the server codes
 * them (lib/variants makeVariants: BUT-001/NV-24L) — with "…" for an item not
 * saved yet, whose code is given on Save — and named (Navy · 24L). Ones the
 * parent has already are left out.
 */
export function freshFromCombos(parentCode: string | null, used: Parameter[], combos: Combination[], have: Set<string>, lookup: (p: Parameter, id: string) => Value | undefined) {
  const seen = new Set<string>()
  const out: Array<{ code: string; words: string }> = []
  for (const c of combos) {
    const key = comboKey(c, used)
    if (have.has(key) || seen.has(key)) continue
    seen.add(key)
    // By the parameters it carries: a label's size alone is one variant (21 Dec 2026), coded by its size.
    const here = used.filter((p) => c[p.id])
    if (!here.length) continue
    const vals = here.map((p) => lookup(p, c[p.id]))
    if (vals.some((v) => !v)) continue
    // An item not saved yet has no code: its new variants show only their own part, WT or BK-18L (8 Dec 2026).
    const own = vals.map((v) => v!.code).join('-')
    out.push({ code: parentCode ? `${parentCode}/${own}` : own, words: vals.map((v) => v!.name).join(' · ') })
  }
  return out
}

/**
 * Every combination of the values ticked that is not a variant yet (two
 * colours × three sizes = six), coded as the server codes it. Nothing while a
 * parameter has none ticked. Kept for the lists of chips.
 */
export function freshVariants(parentCode: string, used: Parameter[], ticked: Record<string, string[]>, have: Set<string>) {
  return freshFromCombos(parentCode, used, cartesian(used, ticked), have, (p, id) => p.values.find((v) => v.id === id))
}

/** "a, b, c and 4 more" */
export const named = (words: string[], n = PREVIEW_CODES) => (words.length > n ? `${words.slice(0, n).join(', ')} and ${words.length - n} more` : words.join(', '))
