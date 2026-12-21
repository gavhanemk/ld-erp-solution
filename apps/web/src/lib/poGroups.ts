/*
 * A fabric bought in colours on a purchase order (8 Dec 2026): one numbered
 * line on the form, the view and the print, while every colour is still saved
 * as its own order row on its own variant item (FAB-011/RED…).
 *
 * The grouping is never stored. A colour row belongs to a line of its item's
 * parent, and a line sits where the first of its rows was. One order may carry
 * the same fabric on two lines (21 Dec 2026, the owner): `savedLineKeys` tells
 * them apart, and a line's key is its fabric's id, or `id#2`, `id#3` for the
 * next ones.
 *
 * Pure, with no imports, so the order form, the order view and the print all
 * group the same way.
 */

/** One combination of parameter values: { [colourId]: redId, [sizeId]: sId }. */
export type Combo = Record<string, string>

/** The fabric a line's key stands for: the part before the #. */
export const parentOfKey = (key?: string | null) => (key ? key.split('#')[0] : '')

/** A key for one more line of a fabric, clear of the keys the order already uses. */
export function freshLineKey(parentId: string, taken: Iterable<string | undefined>): string {
  const used = new Set(taken)
  let key = parentId
  for (let n = 2; used.has(key); n++) key = `${parentId}#${n}`
  return key
}

/** What `savedLineKeys` reads of a saved order line: its colour by item id, or by the item's code where a print has no id. */
export type SavedLineLike = {
  itemId?: string
  lineNote?: string | null
  styleNo?: string | null
  style?: { code: string } | null
  item?: { code?: string; parentItemId?: string | null } | null
}

/**
 * Which fabric line each saved row belongs to; none for a plain row. A line's
 * colours are saved one after another, each with the line's note and style,
 * so a new line starts where the fabric changes, the note or the style
 * differs, or a colour comes round again.
 */
export function savedLineKeys(lines: SavedLineLike[]): Array<string | undefined> {
  const count = new Map<string, number>()
  let cur: { parent: string; key: string; seen: Set<string>; note: string; style: string } | null = null
  return lines.map((l) => {
    const parent = l.item?.parentItemId ?? ''
    if (!parent) {
      cur = null
      return undefined
    }
    const note = (l.lineNote ?? '').trim()
    const style = String(l.styleNo ?? l.style?.code ?? '').trim()
    const colour = l.itemId ?? l.item?.code ?? ''
    if (cur && cur.parent === parent && cur.note === note && cur.style === style && !cur.seen.has(colour)) {
      cur.seen.add(colour)
      return cur.key
    }
    const n = (count.get(parent) ?? 0) + 1
    count.set(parent, n)
    cur = { parent, key: n === 1 ? parent : `${parent}#${n}`, seen: new Set([colour]), note, style }
    return cur.key
  })
}

/**
 * The rows with each parent's rows gathered under one heading, placed where
 * its first row was. Rows with no parent keep their places. `rows` holds no
 * headings of its own.
 */
export function regroup<T>(rows: T[], parentOf: (row: T) => string | undefined, heading: (parentId: string, first: T) => T): T[] {
  const out: T[] = []
  const done = new Set<string>()
  for (const row of rows) {
    const parent = parentOf(row)
    if (!parent) {
      out.push(row)
      continue
    }
    if (done.has(parent)) continue
    done.add(parent)
    out.push(heading(parent, row), ...rows.filter((r) => parentOf(r) === parent))
  }
  return out
}

/** The line number of each row: headings and plain rows are numbered, a colour row (groupOf) is not. */
export function lineNumbers(rows: Array<{ groupOf?: string }>): Array<number | null> {
  let n = 0
  return rows.map((r) => (r.groupOf ? null : ++n))
}

const keyOf = (c: Combo) =>
  Object.keys(c)
    .sort()
    .map((k) => `${k}=${c[k]}`)
    .join('&')

/**
 * The combinations a tick adds: in `after` and not in `before`. Never the gaps
 * already there — an order holding RED-S and BLUE-M that ticks WHITE gains
 * WHITE-S and WHITE-M, not RED-M and BLUE-S.
 */
export function newCombos(before: Combo[], after: Combo[]): Combo[] {
  const had = new Set(before.map(keyOf))
  return after.filter((c) => !had.has(keyOf(c)))
}

/** Whether a colour row stays: every value it is made of is still ticked. */
export function keepsRow(values: Combo, picked: Record<string, string[]>): boolean {
  return Object.entries(values).every(([param, value]) => (picked[param] ?? []).includes(value))
}

/** What is ticked, read off the variants on the order: each parameter's values, each once. */
export function pickedFrom(variants: Array<{ values: Record<string, { id: string } | undefined> }>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const v of variants) {
    for (const [param, value] of Object.entries(v.values)) {
      if (!value) continue
      const list = (out[param] ??= [])
      if (!list.includes(value.id)) list.push(value.id)
    }
  }
  return out
}

export type PrintBlock<L> =
  | { kind: 'single'; no: number; line: L }
  | { kind: 'group'; no: number; parent: { code: string; name: string }; rows: L[] }

/** A saved order's line, as the view and the print group it. */
type PrintLineLike = SavedLineLike & { item?: { parentItemId?: string | null; parentItem?: { code: string; name: string } | null } | null }

/** A saved order's lines as the view and the print show them: each fabric line's colours in one numbered block. */
export function printBlocks<L extends PrintLineLike>(lines: L[]): PrintBlock<L>[] {
  const keys = savedLineKeys(lines)
  const out: PrintBlock<L>[] = []
  const done = new Set<string>()
  for (const [i, line] of lines.entries()) {
    const key = keys[i]
    if (!key) {
      out.push({ kind: 'single', no: out.length + 1, line })
      continue
    }
    if (done.has(key)) continue
    done.add(key)
    const rows = lines.filter((_, j) => keys[j] === key)
    const p = line.item?.parentItem
    out.push({ kind: 'group', no: out.length + 1, parent: { code: p?.code ?? '', name: p?.name ?? '' }, rows })
  }
  return out
}

export type ViewRow<L> =
  | { kind: 'line'; line: L; inGroup: boolean }
  | { kind: 'head' | 'total'; block: Extract<PrintBlock<L>, { kind: 'group' }> }

/** The order view's rows: each fabric's heading, its colour rows, its total; plain lines as they are. */
export function viewRows<L extends PrintLineLike>(lines: L[]): ViewRow<L>[] {
  return printBlocks(lines).flatMap((b): ViewRow<L>[] =>
    b.kind === 'single'
      ? [{ kind: 'line', line: b.line, inGroup: false }]
      : [{ kind: 'head', block: b }, ...b.rows.map((line): ViewRow<L> => ({ kind: 'line', line, inGroup: true })), { kind: 'total', block: b }]
  )
}
