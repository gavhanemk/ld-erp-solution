'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AlertCircle, Ban, Check, ChevronDown, Loader2, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { api, apiErrorMessage } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import {
  cartesian,
  comboKey,
  freshFromCombos,
  hasChanges,
  named,
  NO_CHANGES,
  PREVIEW_CODES,
  valuesKey,
  valuesOf,
  type Combination,
  type HeldVariant,
  type Parameter,
  type Value,
  type VariantChanges,
} from '@/components/masters/variantCombos'

/**
 * An item's colours and sizes as a matrix (2 Dec 2026, the owner: "display a
 * Colour × Size selection matrix … automatically generate all combinations
 * only when the user explicitly selects all"). One component for the New
 * Item form, Edit Item of a parent, and the Variants window.
 *
 *   - Two parameters (Colour and Size): colours down, sizes across, a tick
 *     in each cell. A cell ticked is one variant, made exactly as ticked —
 *     nothing else is multiplied out. The ones it has are ticked, with their
 *     code; unticking one switches it off on Save (it stays, faded, with its
 *     stock and history), ticking a switched-off one switches it back on. Rows and columns start with
 *     the values its variants have; "+ Colour" / "+ Size" add more from the
 *     Parameter Master (or a new one, added to it on the spot), with nothing
 *     ticked. Each row and column has a quick tick, and "Select all
 *     combinations" ticks every cell shown.
 *   - One parameter (a fabric's colours): a chip per value, each one variant.
 *   - Three or more: a list of chips per parameter, every combination of the
 *     ones ticked, as before.
 *
 * The value is what Save will do: the new cells ({ parameterId: valueId }
 * each, sent as `variantCombinations`, or `combinations` from the Variants
 * window) and the variants to switch off or back on, by id. Nothing here
 * removes a variant.
 */
export function VariantMatrix({
  parentCode,
  parameters,
  variants,
  value,
  onChange,
  readOnly = false,
  mayAddValues = false,
  madeWhen = 'when you save',
  showHas = true,
  onDelete,
  heldFixed = false,
}: {
  /** The item's code, for the preview; null for an item not saved yet. */
  parentCode: string | null
  /** The parameters its variants go by, in its category's order. */
  parameters: Parameter[]
  /** The variants it has. */
  variants: HeldVariant[]
  /** The new cells ticked, and the variants unticked or ticked again. */
  value: VariantChanges
  onChange: (next: VariantChanges) => void
  /** Shown, not ticked: no right to make variants. */
  readOnly?: boolean
  /** May add a colour or size to the Parameter Master from here. */
  mayAddValues?: boolean
  /** When the new ones are made: "when you save", "when you press Make". */
  madeWhen?: string
  /** "Has 4." before the preview: left out where its variants are listed just below (the Variants window). */
  showHas?: boolean
  /**
   * Deletes one of its variants for good (3 Dec 2026, the owner: "delete
   * variant for only this item"): a bin under each one it has, on the grid.
   * Resolves to the reason it was refused, or null once deleted. Left out,
   * no bin is shown.
   */
  onDelete?: (v: HeldVariant) => Promise<string | null>
  /**
   * The variants shown are fixed (21 Dec 2026): an item kept as its own colour
   * of a new item (VariantAdopt) shows in its cell, never unticked or switched
   * off from here.
   */
  heldFixed?: boolean
}) {
  // Values added to the Parameter Master from here, by parameter, until the host reloads.
  const [extra, setExtra] = useState<Record<string, Value[]>>({})
  const lists = useMemo(() => Object.fromEntries(parameters.map((p) => [p.id, valuesOf(p, variants, extra[p.id])])), [parameters, variants, extra])
  const lookup = (p: Parameter, id: string) => lists[p.id]?.find((v) => v.id === id)
  const have = useMemo(() => new Set(variants.map((v) => valuesKey(v.values, parameters))), [variants, parameters])
  const fresh = freshFromCombos(parentCode, parameters, value.add, have, lookup)
  const added = (p: Parameter, v: Value) => setExtra((x) => ({ ...x, [p.id]: [...(x[p.id] ?? []).filter((y) => y.id !== v.id), v] }))
  // Variants it has, to be switched off (unticked) or back on (ticked again) on Save.
  const offs = variants.filter((v) => v.isActive && value.off.includes(v.id))
  const ons = variants.filter((v) => !v.isActive && value.on.includes(v.id))
  /** A variant it has, clicked: an active one unticked (or ticked back), a switched-off one ticked (or unticked back). */
  const toggleHeld = (v: HeldVariant) => {
    if (readOnly || heldFixed) return
    if (v.isActive) onChange({ ...value, off: value.off.includes(v.id) ? value.off.filter((x) => x !== v.id) : [...value.off, v.id] })
    else onChange({ ...value, on: value.on.includes(v.id) ? value.on.filter((x) => x !== v.id) : [...value.on, v.id] })
  }

  const shared = { parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, lookup, have, fresh, added, madeWhen, showHas, offs, ons, toggleHeld, onDelete, heldFixed }
  if (parameters.length === 2) return <Grid {...shared} />
  if (parameters.length === 1) return <Chips {...shared} />
  return <ManyChips {...shared} />
}

interface Shared {
  parentCode: string | null
  parameters: Parameter[]
  variants: HeldVariant[]
  value: VariantChanges
  onChange: (next: VariantChanges) => void
  readOnly: boolean
  mayAddValues: boolean
  lists: Record<string, Value[]>
  lookup: (p: Parameter, id: string) => Value | undefined
  have: Set<string>
  fresh: Array<{ code: string; words: string }>
  added: (p: Parameter, v: Value) => void
  madeWhen: string
  showHas: boolean
  offs: HeldVariant[]
  ons: HeldVariant[]
  toggleHeld: (v: HeldVariant) => void
  onDelete?: (v: HeldVariant) => Promise<string | null>
  heldFixed: boolean
}

const lower = (p: Parameter) => p.name.toLowerCase()

/** A combination ticked and not made yet, as a row of its variants list. */
interface Pending {
  key: string
  code: string
  values: Record<string, Value | undefined>
  combo: Combination
}
/**
 * The combinations ticked that it does not have, coded as the server will
 * code them (BUT-001/14L-YL), each once: listed with its variants as "New ·
 * made on save" (3 Dec 2026, the owner: users would think nothing happened).
 */
function pendingOf(parentCode: string | null, parameters: Parameter[], add: Combination[], have: Set<string>, lookup: (p: Parameter, id: string) => Value | undefined): Pending[] {
  const out: Pending[] = []
  const seen = new Set<string>()
  for (const combo of add) {
    const key = comboKey(combo, parameters)
    if (have.has(key) || seen.has(key)) continue
    // By the parameters it carries: a size alone is one variant too (21 Dec 2026).
    const here = parameters.filter((p) => combo[p.id])
    if (!here.length) continue
    const vals = here.map((p) => lookup(p, combo[p.id]))
    if (vals.some((v) => !v)) continue
    seen.add(key)
    // An item not saved yet has no code: its new variants show only their own part, WT or BK-18L (8 Dec 2026).
    const own = vals.map((v) => v!.code).join('-')
    out.push({ key, code: parentCode ? `${parentCode}/${own}` : own, values: Object.fromEntries(here.map((p, i) => [p.id, vals[i]])), combo })
  }
  return out
}

/** What a cell or chip of a variant it has says, by what Save will do with it. */
const heldTitle = (v: HeldVariant, change: 'off' | 'on' | null) =>
  change === 'off'
    ? `${v.code} will be switched off when you save (its stock and history stay) — tick to keep it`
    : change === 'on'
      ? `${v.code} will be switched back on when you save — untick to leave it off`
      : v.isActive
        ? `${v.code} exists — untick to switch it off (its stock and history stay)`
        : `${v.code} is switched off — tick to switch it back on`
/** What Save will do with a variant it has. */
const changeOf = (v: HeldVariant, value: VariantChanges): 'off' | 'on' | null =>
  v.isActive && value.off.includes(v.id) ? 'off' : !v.isActive && value.on.includes(v.id) ? 'on' : null
const codesOf = (vs: HeldVariant[]) => named(vs.map((v) => v.code), PREVIEW_CODES)

/** The line under the ticks: what it has, and what Save will make. */
function Preview({
  fresh,
  parentCode,
  has,
  nothing,
  madeWhen,
  offs,
  ons,
}: {
  fresh: Shared['fresh']
  parentCode: string | null
  has: React.ReactNode
  nothing: string
  madeWhen: string
  offs: HeldVariant[]
  ons: HeldVariant[]
}) {
  const parts: React.ReactNode[] = []
  if (fresh.length)
    parts.push(
      <span key="make">
        <span className="text-foreground font-medium">Will make {fresh.length} new:</span>{' '}
        {fresh.slice(0, PREVIEW_CODES).map((f, i) => (
          <span key={f.code} title={f.words}>
            {i > 0 && ', '}
            <span className="text-primary font-mono">{f.code}</span>
          </span>
        ))}
        {fresh.length > PREVIEW_CODES && <> and {fresh.length - PREVIEW_CODES} more</>}
      </span>,
    )
  if (offs.length)
    parts.push(
      <span key="off">
        <span className="text-foreground font-medium">{parts.length ? 'will' : 'Will'} switch off {offs.length}:</span> <span className="font-mono text-red-400">{codesOf(offs)}</span>
      </span>,
    )
  if (ons.length)
    parts.push(
      <span key="on">
        <span className="text-foreground font-medium">{parts.length ? 'will' : 'Will'} switch on {ons.length}:</span> <span className="text-primary font-mono">{codesOf(ons)}</span>
      </span>,
    )
  return (
    <p className="form-help mt-0">
      {has}
      {parts.length ? (
        <>
          {parts.map((x, i) => (
            <span key={i}>
              {i > 0 && '; '}
              {x}
            </span>
          ))}
          .{' '}
          {fresh.length > 0 && (
            <>
              Made {madeWhen}, each with its own code, stock and barcode{parentCode ? '' : ', coded after the item’s own code'}; the item itself holds none.
            </>
          )}
          {offs.length > 0 && <> Switched off is never removed: its stock and history stay, and it can be ticked on again.</>}
        </>
      ) : (
        <span>{nothing}</span>
      )}
    </p>
  )
}

/* ---------------------------------------------------------------------------
 * Colour × Size
 * ------------------------------------------------------------------------- */

function Grid({ parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, lookup, have, fresh, added, offs, ons, onDelete, showHas, toggleHeld, heldFixed }: Shared) {
  // Sizes across, colours down; with neither called Size, the first parameter down.
  const colP = parameters.find((p) => p.code === 'SIZE') ?? parameters[1]
  const rowP = parameters.find((p) => p !== colP)!
  const at = (r: string, c: string) => `${r}|${c}`
  const keyOf = (c: Combination) => at(c[rowP.id], c[colP.id])

  // The cells it has, and the new ones ticked.
  const held = useMemo(() => {
    const m = new Map<string, HeldVariant>()
    for (const v of variants) {
      const r = v.values[rowP.id]?.id
      const c = v.values[colP.id]?.id
      if (r && c) m.set(at(r, c), v)
    }
    return m
  }, [variants, rowP.id, colP.id])
  const ticked = new Set(value.add.filter((c) => c[rowP.id] && c[colP.id]).map(keyOf))

  // Rows and columns shown: what its variants have and what is ticked, plus any ticked on the chips.
  const seed = (p: Parameter) => [
    ...new Set([...variants.map((v) => v.values[p.id]?.id), ...value.add.map((c) => c[p.id])].filter((x): x is string => Boolean(x))),
  ]
  const [rowIds, setRowIds] = useState<string[]>(() => seed(rowP))
  const [colIds, setColIds] = useState<string[]>(() => seed(colP))
  // Made since (the Variants window reloads): their colours and sizes join the grid; nothing shown is dropped.
  useEffect(() => {
    setRowIds((ids) => [...new Set([...ids, ...seed(rowP)])])
    setColIds((ids) => [...new Set([...ids, ...seed(colP)])])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants, value])
  const rows = (lists[rowP.id] ?? []).filter((v) => rowIds.includes(v.id))
  const cols = (lists[colP.id] ?? []).filter((v) => colIds.includes(v.id))
  const heldRows = new Set(variants.map((v) => v.values[rowP.id]?.id))
  const heldCols = new Set(variants.map((v) => v.values[colP.id]?.id))

  /** A cell ticked: a variant it has while in use (or to be switched back on), a new one while ticked. */
  const cellOn = (r: string, c: string) => {
    const h = held.get(at(r, c))
    if (!h) return ticked.has(at(r, c))
    const change = changeOf(h, value)
    return h.isActive ? change !== 'off' : change === 'on'
  }
  /**
   * New cells ticked or unticked, in one change. The grid only adds (3 Dec
   * 2026, the owner: "this ui is confusing"): a variant it has is left as it
   * is here, and switched off or deleted in the list under the grid.
   */
  const withCells = (base: VariantChanges, cells: Array<[string, string]>, on: boolean): VariantChanges => {
    let add = base.add
    for (const [r, c] of cells) {
      if (held.has(at(r, c))) continue
      add = add.filter((x) => keyOf(x) !== at(r, c))
      if (on) add = [...add, { [rowP.id]: r, [colP.id]: c }]
    }
    return { ...base, add }
  }

  /**
   * Variants it has among these cells, switched off (on = false) or back on
   * (on = true) on Save — never removed: a whole colour or size unticked or
   * ticked again in its dropdown (3 Dec 2026, the owner: "user is not able to
   * untick from dropdown").
   */
  const withHeld = (base: VariantChanges, cells: Array<[string, string]>, on: boolean): VariantChanges => {
    let off = base.off
    let onIds = base.on
    for (const [r, c] of cells) {
      const h = held.get(at(r, c))
      if (!h) continue
      if (h.isActive) {
        off = off.filter((id) => id !== h.id)
        if (!on) off = [...off, h.id]
      } else {
        onIds = onIds.filter((id) => id !== h.id)
        if (on) onIds = [...onIds, h.id]
      }
    }
    return { ...base, off, on: onIds }
  }

  /**
   * Picked: on the grid. A new colour (or size) is picked with its boxes empty
   * (3 Dec 2026, the owner: "when user added only colour then only colour
   * should get added in matrix, then user will select sizes"); one with
   * variants made reads as unpicked once all of them are (to be) switched off.
   */
  const rowTicked = (r: string) => rowIds.includes(r) && (!heldRows.has(r) || !cols.length || cols.some((c) => cellOn(r, c.id)))
  const colTicked = (c: string) => colIds.includes(c) && (!heldCols.has(c) || !rows.length || rows.some((r) => cellOn(r.id, c)))

  /**
   * A colour picked: on the grid with its boxes empty, to tick the sizes it
   * comes in; its own variants, if it has any, switched back on. Unpicked: its
   * new boxes untaken and its own variants switched off on Save.
   */
  /*
   * A size alone is one variant while no colour is picked (21 Dec 2026, the
   * owner: a label needs its size, its colour optional). The first colour
   * picked puts the sizes on the grid instead, to tick by colour; the last one
   * taken off a new item takes it back to its sizes alone.
   */
  const bySizeAlone = (ids: string[]): Combination[] => ids.map((c) => ({ [colP.id]: c }))
  const withoutSizeAlone = (base: VariantChanges): VariantChanges => ({ ...base, add: base.add.filter((c) => c[rowP.id]) })

  const toggleRow = (r: string) => {
    if (readOnly) return
    const every = cols.map((c): [string, string] => [r, c.id])
    if (rowTicked(r)) {
      const next = withHeld(withCells(value, every, false), every, false)
      // One with nothing made in it leaves the grid; one with variants stays, shown as switched off.
      if (!heldRows.has(r)) setRowIds((ids) => ids.filter((x) => x !== r))
      const last = !variants.length && rows.every((x) => x.id === r)
      onChange({ ...next, add: last ? bySizeAlone(cols.map((c) => c.id)) : next.add.filter((c) => c[rowP.id] !== r || heldRows.has(r)) })
      return
    }
    setRowIds((ids) => (ids.includes(r) ? ids : [...ids, r]))
    const base = rows.length ? value : withoutSizeAlone(value)
    if (heldRows.has(r)) onChange(withHeld(base, every, true))
    else if (base !== value) onChange(base)
  }
  /** A size ticked or unticked, the same way. */
  const toggleCol = (c: string) => {
    if (readOnly) return
    const every = rows.map((r): [string, string] => [r.id, c])
    if (colTicked(c)) {
      const next = withHeld(withCells(value, every, false), every, false)
      if (!heldCols.has(c)) setColIds((ids) => ids.filter((x) => x !== c))
      onChange({ ...next, add: next.add.filter((x) => x[colP.id] !== c || heldCols.has(c)) })
      return
    }
    setColIds((ids) => (ids.includes(c) ? ids : [...ids, c]))
    if (heldCols.has(c)) onChange(withHeld(value, every, true))
    else if (!rows.length) onChange({ ...value, add: [...value.add.filter((x) => x[colP.id] !== c), ...bySizeAlone([c])] })
  }

  // ← → ↑ ↓ move between the cells; Space ticks (the box's own).
  const table = useRef<HTMLTableElement>(null)
  const move = (e: React.KeyboardEvent<HTMLInputElement>, ri: number, ci: number) => {
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key] as [number, number] | undefined
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    e.preventDefault()
    for (let r = ri + step[0], c = ci + step[1]; r >= 0 && c >= 0 && r < rows.length && c < cols.length; r += step[0], c += step[1]) {
      const box = table.current?.querySelector<HTMLInputElement>(`input[data-cell="${r}-${c}"]`)
      if (box && !box.disabled) {
        box.focus()
        return
      }
    }
  }

  const changed = value.add.length + value.off.length + value.on.length > 0


  return (
    <div className="border-border space-y-3 rounded-lg border p-3" role="group" aria-label={`${rowP.name} × ${colP.name}`}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ValuePicker
          parameter={rowP}
          values={lists[rowP.id] ?? []}
          isTicked={rowTicked}
          isMade={(id) => heldRows.has(id)}
          isFixed={heldFixed ? (id) => heldRows.has(id) : undefined}
          onToggle={toggleRow}
          readOnly={readOnly}
          mayAdd={mayAddValues}
          onAdded={(v) => {
            added(rowP, v)
            setRowIds((ids) => (ids.includes(v.id) ? ids : [...ids, v.id]))
            if (!rows.length) onChange(withoutSizeAlone(value))
          }}
        />
        <ValuePicker
          parameter={colP}
          values={lists[colP.id] ?? []}
          isTicked={colTicked}
          isMade={(id) => heldCols.has(id)}
          isFixed={heldFixed ? (id) => heldCols.has(id) : undefined}
          onToggle={toggleCol}
          readOnly={readOnly}
          mayAdd={mayAddValues}
          onAdded={(v) => {
            added(colP, v)
            setColIds((ids) => (ids.includes(v.id) ? ids : [...ids, v.id]))
            if (!rows.length) onChange({ ...value, add: [...value.add.filter((x) => x[colP.id] !== v.id), ...bySizeAlone([v.id])] })
          }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">Combinations</p>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-xs" aria-live="polite">
          <span className="tabular-nums">
            {variants.length} made · {fresh.length} new on save
            {offs.length ? ` · ${offs.length} to switch off` : ''}
            {ons.length ? ` · ${ons.length} to switch on` : ''}
          </span>
          {changed && !readOnly && (
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => onChange({ ...NO_CHANGES, ...(value.extend ? { extend: value.extend } : {}) })}
              title="Undo every tick and untick made here"
            >
              Undo changes
            </button>
          )}
        </div>
      </div>
      {rows.length > 0 && cols.length > 0 ? (
        // Scrolls in its own box, both ways, under a header that stays; the page never does.
        <div className="border-border max-h-[19rem] max-w-full overflow-auto rounded-lg border">
          <table ref={table} className="w-full text-sm" aria-label={`${rowP.name} × ${colP.name}`}>
            <thead className="bg-muted sticky top-0 z-10">
              <tr>
                <th scope="col" className="text-muted-foreground px-3 py-2 text-left text-xs font-medium">
                  {rowP.name}
                </th>
                {cols.map((c) => (
                  <th key={c.id} scope="col" className="border-border text-foreground min-w-[5.5rem] whitespace-nowrap border-l px-2 py-2 text-center text-sm font-medium">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={r.id} className="border-border border-t">
                  <th scope="row" className="text-foreground whitespace-nowrap px-3 py-1.5 text-left font-medium">
                    {r.name}
                  </th>
                  {cols.map((c, ci) => {
                    const h = held.get(at(r.id, c.id))
                    const change = h ? changeOf(h, value) : null
                    const isOn = cellOn(r.id, c.id)
                    const label = `${r.name}, ${c.name}`
                    if (h) {
                      return (
                        <td
                          key={c.id}
                          className="border-border text-muted-foreground border-l px-2 py-2 text-center"
                          title={heldFixed ? `${h.code}: stays just as it is` : `${h.code}: already made — switch it off or delete it in the list below`}
                          data-held={h.isActive ? 'on' : 'off'}
                          data-change={change ?? undefined}
                        >
                          {isOn ? (
                            <Check size={15} className="mx-auto opacity-60" aria-label={`${label}: made`} />
                          ) : (
                            <span className={`text-[10px] font-medium ${change === 'off' ? 'text-red-400' : ''}`}>{change === 'off' ? 'off on save' : 'off'}</span>
                          )}
                        </td>
                      )
                    }
                    return (
                      <td
                        key={c.id}
                        className={`border-border border-l px-2 py-1.5 text-center align-top ${isOn ? 'bg-primary/5' : ''}`}
                        title={`${label}${isOn ? ': made on save' : ''}`}
                      >
                        <label className={`inline-flex flex-col items-center gap-0.5 ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            className="accent-primary h-4 w-4"
                            checked={isOn}
                            disabled={readOnly}
                            aria-label={label}
                            data-cell={`${ri}-${ci}`}
                            onChange={(e) => onChange(withCells(value, [[r.id, c.id]], e.target.checked))}
                            onKeyDown={(e) => move(e, ri, ci)}
                          />
                          {isOn && <span className="text-primary text-[10px] font-medium leading-tight">new</span>}
                        </label>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : cols.length > 0 ? (
        <p className="border-border text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-center text-sm">
          By {lower(colP)} alone: each {lower(colP)} picked is one variant, made when you save. {rowP.name}s are optional — pick them too to make
          each {lower(colP)} in a {lower(rowP)}.
        </p>
      ) : (
        <p className="border-border text-muted-foreground rounded-lg border border-dashed px-3 py-4 text-center text-sm">
          Pick the {lower(colP)}s it comes in above, and {lower(rowP)}s too if it comes in them.
        </p>
      )}
      {!readOnly && rows.length > 0 && cols.length > 0 && (() => {
        const bare = rows.filter((r) => !heldRows.has(r.id) && !cols.some((c) => cellOn(r.id, c.id))).map((r) => r.name)
        return bare.length ? (
          <p className="border-border bg-muted/40 text-foreground flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
            <AlertCircle size={15} className="mt-0.5 shrink-0 text-amber-500" />
            <span>
              Tick the {lower(colP)}s for <span className="font-medium">{named(bare)}</span> in the grid above. Nothing is made for {bare.length === 1 ? 'it' : 'them'} until a box is ticked.
            </span>
          </p>
        ) : null
      })()}
      {fresh.length > 0 && (
        <p className="text-muted-foreground text-xs">
          New on save: <span className="text-primary font-mono">{named(fresh.map((f) => f.code))}</span>
        </p>
      )}
      {showHas && (variants.length > 0 || fresh.length > 0) && (
        <HeldList
          rowP={rowP}
          colP={colP}
          variants={variants}
          pending={pendingOf(parentCode, parameters, value.add, have, lookup)}
          onRemovePending={(combo) => onChange({ ...value, add: value.add.filter((c) => comboKey(c, parameters) !== comboKey(combo, parameters)) })}
          value={value}
          onChange={onChange}
          readOnly={readOnly}
          toggleHeld={toggleHeld}
          onDelete={onDelete}
          heldFixed={heldFixed}
        />
      )}
    </div>
  )
}

/**
 * The variants an item has, under its grid (3 Dec 2026): one row each, with
 * Switch off / Switch on (done on Save; stock and history stay) and, for an
 * Admin, Delete for good — asked in a window first, and refused by the server
 * for one ever used. The colour and size stay in Masters → Parameters.
 */
function HeldList({
  rowP,
  colP,
  variants,
  pending,
  onRemovePending,
  value,
  onChange,
  readOnly,
  toggleHeld,
  onDelete,
  heldFixed = false,
}: {
  rowP: Parameter
  /** The second parameter, when its variants go by two (Colour and Size). */
  colP?: Parameter
  variants: HeldVariant[]
  /** Ticked and not made yet: listed first as "New · made on save". */
  pending: Pending[]
  onRemovePending: (combo: Combination) => void
  value: VariantChanges
  onChange: (next: VariantChanges) => void
  readOnly: boolean
  toggleHeld: (v: HeldVariant) => void
  onDelete?: (v: HeldVariant) => Promise<string | null>
  heldFixed?: boolean
}) {
  const [asking, setAsking] = useState<HeldVariant | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const sorted = [...variants]
    .sort((a, b) => a.code.localeCompare(b.code))
    .filter((v) => !q || [v.code, v.values[rowP.id]?.name, colP ? v.values[colP.id]?.name : ''].some((x) => (x ?? '').toLowerCase().includes(q)))
  const newOnes = pending.filter(
    (n) => !q || [n.code, n.values[rowP.id]?.name, colP ? n.values[colP.id]?.name : ''].some((x) => (x ?? '').toLowerCase().includes(q)),
  )
  // "WHITE · 14L", or just "14L"
  const words = (v: HeldVariant) => [v.values[rowP.id]?.name, colP ? v.values[colP.id]?.name : undefined].filter(Boolean).join(' · ')

  const remove = async () => {
    if (!asking || !onDelete) return
    setDeleting(true)
    setRefused(null)
    const why = await onDelete(asking)
    setDeleting(false)
    if (why) {
      setRefused(why)
      return
    }
    // Gone: nothing is left to switch off or on for it.
    onChange({ ...value, off: value.off.filter((x) => x !== asking.id), on: value.on.filter((x) => x !== asking.id) })
    setAsking(null)
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">
          Its variants{' '}
          <span className="font-normal normal-case tracking-normal">
            ({variants.length}
            {pending.length ? ` + ${pending.length} new` : ''})
          </span>
        </p>
        {variants.length + pending.length > 6 && (
          <div className="relative w-full sm:w-64">
            <Search size={13} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={colP ? `Search code, ${lower(rowP)} or ${lower(colP)}…` : `Search code or ${lower(rowP)}…`}
              aria-label="Search its variants"
              className="form-input h-9 py-0 pl-8 text-sm"
            />
          </div>
        )}
      </div>
      <div className="border-border max-h-[18rem] overflow-auto rounded-lg border">
        <table className="data-table">
          <thead className="bg-muted sticky top-0 z-10">
            <tr>
              <th>Code</th>
              <th>{rowP.name}</th>
              {colP && <th>{colP.name}</th>}
              <th>Status</th>
              {!readOnly && <th className="text-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {newOnes.map((n) => (
              <tr key={`new-${n.key}`} className="bg-primary/5">
                <td className="text-primary whitespace-nowrap font-mono text-xs">{n.code}</td>
                <td className="whitespace-nowrap">{n.values[rowP.id]?.name ?? '—'}</td>
                {colP && <td className="whitespace-nowrap">{n.values[colP.id]?.name ?? '—'}</td>}
                <td className="text-primary whitespace-nowrap text-xs font-medium">New · made on save</td>
                {!readOnly && (
                  <td className="whitespace-nowrap text-right">
                    <button type="button" className="btn-ghost h-7 gap-1 px-2 text-xs" onClick={() => onRemovePending(n.combo)} title={`Don’t make ${n.code}`}>
                      <X size={12} /> Remove
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {sorted.length === 0 && newOnes.length === 0 && (
              <tr>
                <td colSpan={(readOnly ? 3 : 4) + (colP ? 1 : 0)} className="text-muted-foreground py-6 text-center text-sm">
                  No variant matches “{query}”.
                </td>
              </tr>
            )}
            {sorted.map((v) => {
              const change = changeOf(v, value)
              const status = heldFixed
                ? 'Stays as it is'
                : change === 'off'
                  ? 'Switches off on save'
                  : change === 'on'
                    ? 'Switches on on save'
                    : v.isActive
                      ? 'Active'
                      : 'Switched off'
              return (
                <tr key={v.id} className={v.isActive && change !== 'off' ? undefined : 'opacity-60'}>
                  <td className="whitespace-nowrap font-mono text-xs">{v.code}</td>
                  <td className="whitespace-nowrap">{v.values[rowP.id]?.name ?? '—'}</td>
                  {colP && <td className="whitespace-nowrap">{v.values[colP.id]?.name ?? '—'}</td>}
                  <td className={`whitespace-nowrap text-xs ${change === 'off' ? 'text-red-400' : change === 'on' ? 'text-primary' : ''}`}>{status}</td>
                  {!readOnly && heldFixed && <td />}
                  {!readOnly && !heldFixed && (
                    <td className="whitespace-nowrap text-right">
                      <button
                        type="button"
                        className="btn-ghost h-7 gap-1 px-2 text-xs"
                        onClick={() => toggleHeld(v)}
                        title={change ? 'Undo' : v.isActive ? `Switch ${v.code} off when you save: no longer offered; its stock and history stay` : `Switch ${v.code} back on when you save`}
                      >
                        {change ? (
                          <>
                            <RotateCcw size={12} /> Undo
                          </>
                        ) : v.isActive ? (
                          <>
                            <Ban size={12} /> Switch off
                          </>
                        ) : (
                          <>
                            <RotateCcw size={12} /> Switch on
                          </>
                        )}
                      </button>
                      {onDelete && (
                        <button
                          type="button"
                          className="btn-ghost h-7 gap-1 px-2 text-xs text-red-400"
                          onClick={() => {
                            setRefused(null)
                            setAsking(v)
                          }}
                          title={`Delete ${v.code} for good`}
                        >
                          <Trash2 size={12} /> Delete
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {asking && (
        <FormFrame
          icon={Trash2}
          title="Delete variant"
          subtitle={asking.code}
          width="max-w-md"
          layer="z-[60]"
          busy={deleting}
          error={refused}
          onClose={() => setAsking(null)}
          primaryInHeader={false}
          primary={
            <button type="button" className="btn-danger" onClick={() => void remove()} disabled={deleting}>
              {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />} Delete
            </button>
          }
          footer={
            <button type="button" className="btn-secondary" onClick={() => setAsking(null)} disabled={deleting}>
              Cancel
            </button>
          }
        >
          <p className="text-sm">
            Delete <span className="font-mono font-medium">{asking.code}</span> ({words(asking)}) from this item for good?
          </p>
          <p className="text-muted-foreground text-sm">
            {colP ? `${asking.values[rowP.id]?.name} and ${asking.values[colP.id]?.name} stay` : `${asking.values[rowP.id]?.name} stays`} in Masters → Parameters for other items. A variant that has stock, documents or a BOM can’t be deleted — switch it off instead.
          </p>
        </FormFrame>
      )}
    </div>
  )
}

/**
 * One parameter's values as a form field (3 Dec 2026, the owner: "when there
 * are more than 50 colours the page will look a mess"): the ones picked as
 * tags in the box; the box opens a list to search and tick, picked ones at the
 * top, with "+ New" at its foot. A value with variants already made is
 * marked "made": unticked, its variants are switched off on Save (ticked
 * again, back on); a single one is switched off or deleted in the list.
 */
export function ValuePicker({
  parameter,
  values,
  isTicked,
  isMade,
  isFixed,
  onToggle,
  readOnly,
  mayAdd,
  onAdded,
  hideLabel = false,
  owner = 'item',
  addValue,
}: {
  parameter: Parameter
  values: Value[]
  isTicked: (id: string) => boolean
  isMade: (id: string) => boolean
  /** Shown picked and never unpicked here (an item kept as its own colour, 21 Dec 2026). */
  isFixed?: (id: string) => boolean
  onToggle: (id: string) => void
  readOnly: boolean
  mayAdd: boolean
  onAdded: (v: Value) => void
  /** Adds a value another way than Masters' own (a sample's colour, 14 Dec 2026): the code is made from the name. */
  addValue?: (name: string) => Promise<Value>
  /** The form gives the field its own label (the Style form's Colours, 8 Dec 2026). */
  hideLabel?: boolean
  /** What the values are picked for, in the remove button's words. */
  owner?: 'item' | 'style'
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Escape with the list open closes the list only, wherever the focus is in it, never the form it sits in.
  useEscape(() => setOpen(false), open)
  const word = lower(parameter)
  const picked = values.filter((v) => isTicked(v.id))
  const q = query.trim().toLowerCase()
  const shown = values.filter((v) => !q || v.name.toLowerCase().includes(q) || v.code.toLowerCase().includes(q))
  // The picked ones first, so they are easy to find and untick.
  const ordered = [...shown.filter((v) => isTicked(v.id)), ...shown.filter((v) => !isTicked(v.id))]
  const TAGS = 6
  const close = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    // Only the list closes, never the window it sits in.
    e.stopPropagation()
    setOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
    <div className="relative">
      {!hideLabel && <p className="form-label">{parameter.name}s</p>}
      <Popover.Anchor asChild>
      <div
        ref={box}
        role="button"
        tabIndex={readOnly ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${parameter.name}s: ${picked.map((v) => v.name).join(', ') || 'none picked'}`}
        onClick={() => !readOnly && setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (readOnly) return
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
          }
          close(e)
        }}
        className={`form-input relative flex min-h-[2.625rem] flex-wrap items-center gap-1.5 py-1.5 pr-9 ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
      >
        {picked.length === 0 && <span className="text-muted-foreground">Pick {word}s…</span>}
        {picked.slice(0, TAGS).map((v) => (
          <span key={v.id} className="border-primary/30 bg-primary/10 text-foreground inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
            {v.name}
            {!readOnly && !isFixed?.(v.id) && (
              <button
                type="button"
                aria-label={`Remove ${v.name}`}
                title={isMade(v.id) ? `Untick ${v.name}: its variants are switched off when you save` : `Remove ${v.name} from this ${owner}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation()
                  onToggle(v.id)
                }}
              >
                <X size={11} />
              </button>
            )}
          </span>
        ))}
        {picked.length > TAGS && <span className="text-muted-foreground text-xs">+{picked.length - TAGS} more</span>}
        <ChevronDown size={15} className="text-muted-foreground pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
      </div>
      </Popover.Anchor>

      {/* In a layer above the page, as a dropdown is (8 Dec 2026, the owner: the
        list was cut off inside the order's item table). It opens upwards
        when there is no room below, and is as wide as the box. */}
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // A click on the box itself is its own toggle, not a click away.
          onInteractOutside={(e) => {
            if (box.current?.contains(e.target as Node)) e.preventDefault()
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="bg-popover border-border z-[1000] flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-[16rem] flex-col overflow-hidden rounded-lg border shadow-xl"
        >
          <div className="border-border flex items-center gap-2 border-b px-2.5 py-2">
            <Search size={13} className="text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={close}
              placeholder={`Search ${values.length} ${word}s…`}
              aria-label={`Search ${word}s`}
              className="text-foreground placeholder:text-muted-foreground flex-1 bg-transparent text-sm focus:outline-none"
            />
          </div>
          <ul role="listbox" aria-multiselectable="true" aria-label={`${parameter.name}s`} className="min-h-0 flex-1 overflow-y-auto p-1">
            {ordered.map((v) => {
              const on = isTicked(v.id)
              const made = isMade(v.id)
              return (
                <li key={v.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => !isFixed?.(v.id) && onToggle(v.id)}
                    title={isFixed?.(v.id) ? `${v.name} stays as it is` : made ? (on ? `Untick to switch ${v.name}'s variants off when you save` : `Tick to switch ${v.name}'s variants back on when you save`) : undefined}
                    className="hover:bg-secondary flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm"
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                      {on && <Check size={11} />}
                    </span>
                    <span className="text-foreground min-w-0 flex-1 truncate">{v.name}</span>
                    {made && <span className="text-muted-foreground text-[10px]">made</span>}
                    <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                  </button>
                </li>
              )
            })}
            {ordered.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center text-xs">No {word} matches “{query}”.</li>}
          </ul>
          <div className="border-border flex items-center justify-between gap-2 border-t px-2.5 py-1.5">
            <span className="text-muted-foreground text-[11px]">{picked.length} picked</span>
            {mayAdd && !readOnly && (
              <button
                type="button"
                className="text-primary flex items-center gap-1 text-xs font-medium hover:underline"
                onClick={() => {
                  setAdding(query.trim())
                  setOpen(false)
                }}
              >
                <Plus size={12} /> New {word}
                {query.trim() ? ` “${query.trim()}”` : ''}
              </button>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>

      {adding !== null && (
        <div className="mt-2">
          <NewValueBox
            parameter={parameter}
            initialName={adding}
            onAdded={(v) => {
              onAdded(v)
              setAdding(null)
              setQuery('')
            }}
            onCancel={() => setAdding(null)}
            note="Added to Masters → Parameters, and picked here."
            addValue={addValue}
          />
        </div>
      )}
    </div>
    </Popover.Root>
  )
}

/* ---------------------------------------------------------------------------
 * One parameter: a chip per value, each one variant
 * ------------------------------------------------------------------------- */

function Chips({ parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, lookup, have, fresh, added, showHas, offs, ons, toggleHeld, onDelete, heldFixed }: Shared) {
  // Laid out as the colour × size grid is (3 Dec 2026, the owner: "open in a more structured way"):
  // a dropdown field to pick from, a line of what Save does, and its variants listed under.
  const p = parameters[0]
  // Its variant of each value (by one parameter, one variant a value).
  const held = new Map<string, HeldVariant>()
  for (const v of variants) {
    const id = v.values[p.id]?.id
    if (id) held.set(id, v)
  }
  const ticked = new Set(value.add.map((c) => c[p.id]).filter(Boolean))
  const isOn = (id: string) => {
    const h = held.get(id)
    if (!h) return ticked.has(id)
    const change = changeOf(h, value)
    return h.isActive ? change !== 'off' : change === 'on'
  }
  /** A value picked is one new variant; one it has is switched off (unpicked) or back on, on Save. */
  const toggle = (id: string) => {
    if (readOnly) return
    const h = held.get(id)
    if (h) return toggleHeld(h)
    onChange({ ...value, add: ticked.has(id) ? value.add.filter((c) => c[p.id] !== id) : [...value.add, { [p.id]: id }] })
  }
  const changed = value.add.length + value.off.length + value.on.length > 0

  return (
    <div className="border-border space-y-3 rounded-lg border p-3" role="group" aria-label={`${p.name}s`}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ValuePicker
          parameter={p}
          values={lists[p.id] ?? []}
          isTicked={isOn}
          isMade={(id) => held.has(id)}
          isFixed={heldFixed ? (id) => held.has(id) : undefined}
          onToggle={toggle}
          readOnly={readOnly}
          mayAdd={mayAddValues}
          onAdded={(v) => {
            added(p, v)
            onChange({ ...value, add: [...value.add.filter((c) => c[p.id] !== v.id), { [p.id]: v.id }] })
          }}
        />
      </div>
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-xs" aria-live="polite">
        <span className="tabular-nums">
          {variants.length} made · {fresh.length} new on save
          {offs.length ? ` · ${offs.length} to switch off` : ''}
          {ons.length ? ` · ${ons.length} to switch on` : ''}
        </span>
        {changed && !readOnly && (
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => onChange({ ...NO_CHANGES, ...(value.extend ? { extend: value.extend } : {}) })}
            title="Undo every pick and unpick made here"
          >
            Undo changes
          </button>
        )}
      </div>
      {fresh.length > 0 && (
        <p className="text-muted-foreground text-xs">
          New on save: <span className="text-primary font-mono">{named(fresh.map((f) => f.code))}</span>
        </p>
      )}
      {showHas && (variants.length > 0 || fresh.length > 0) && (
        <HeldList
          rowP={p}
          variants={variants}
          pending={pendingOf(parentCode, parameters, value.add, have, lookup)}
          onRemovePending={(combo) => onChange({ ...value, add: value.add.filter((c) => c[p.id] !== combo[p.id]) })}
          value={value}
          onChange={onChange}
          readOnly={readOnly}
          toggleHeld={toggleHeld}
          onDelete={onDelete}
          heldFixed={heldFixed}
        />
      )}
    </div>
  )
}

/* ---------------------------------------------------------------------------
 * Three parameters or more: every combination of the values ticked, as before
 * ------------------------------------------------------------------------- */

function ManyChips({ parentCode, parameters, variants, value, onChange, readOnly, lists, have, fresh, madeWhen, showHas, offs, ons }: Shared) {
  const [ticks, setTicks] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(parameters.map((p) => [p.id, [...new Set(value.add.map((c) => c[p.id]).filter(Boolean))]])),
  )
  const toggle = (pid: string, id: string) => {
    if (readOnly) return
    const next = { ...ticks, [pid]: (ticks[pid] ?? []).includes(id) ? ticks[pid].filter((x) => x !== id) : [...(ticks[pid] ?? []), id] }
    setTicks(next)
    // Only the ones it doesn't have yet are sent.
    onChange({ ...value, add: cartesian(parameters, next).filter((c) => !have.has(comboKey(c, parameters))) })
  }
  const short = parameters.find((p) => !(ticks[p.id] ?? []).length)
  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      {parameters.map((p) => (
        <div key={p.id}>
          <p className="text-muted-foreground mb-1.5 text-xs font-semibold uppercase tracking-wide">{p.name}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={p.name}>
            {(lists[p.id] ?? []).map((v) => {
              const on = (ticks[p.id] ?? []).includes(v.id)
              const onVariants = variants.filter((x) => x.values[p.id]?.id === v.id).length
              return (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={readOnly || undefined}
                  onClick={() => toggle(p.id, v.id)}
                  title={`${v.name} (${v.code})${onVariants ? ` — on ${onVariants} of its variants` : ''}`}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                    on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                  }`}
                >
                  {on && <Check size={12} className="text-primary" />}
                  {v.name}
                  <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <div className="border-border/70 border-t pt-2.5">
        <Preview
          fresh={fresh}
          parentCode={parentCode}
          madeWhen={madeWhen}
          has={showHas && variants.length ? <span className="text-foreground font-medium">Has {variants.length}. </span> : null}
          offs={offs}
          ons={ons}
          nothing={
            short
              ? `Tick at least one ${lower(short)}: every combination of the values ticked is made, one of each parameter.`
              : 'Every combination ticked is already a variant.'
          }
        />
      </div>
    </div>
  )
}

/**
 * A new colour or size, added to the Parameter Master from the item form: a
 * name, and a short code made from it when none is typed (the server's
 * nextValueCode). Enter in the code box adds it; Esc closes the box.
 */
export function NewValueBox({
  parameter,
  onAdded,
  onCancel,
  note,
  initialName = '',
  addValue,
}: {
  parameter: Parameter
  onAdded: (v: Value) => void
  onCancel: () => void
  note?: string
  /** The name searched for, to start with. */
  initialName?: string
  /** Adds it another way than Masters' own (a sample's colour): no code box, the code is made from the name. */
  addValue?: (name: string) => Promise<Value>
}) {
  const [name, setName] = useState(initialName)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const word = lower(parameter)
  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const add = async () => {
    if (busy) return
    const typed = name.trim().replace(/\s+/g, ' ')
    if (!typed) {
      setProblem(`Type the new ${word}'s name.`)
      nameRef.current?.focus()
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const v = addValue
        ? await addValue(typed)
        : (await api.post<{ data: Value }>('/masters/parameter-values', { parameterId: parameter.id, name: typed, ...(code.trim() ? { code: code.trim() } : {}) })).data
      onAdded({ id: v.id, name: v.name, code: v.code })
    } catch (err) {
      // "Colour has Teal (TEA) already." — the server's words, beside the box.
      setProblem(apiErrorMessage(err, `Could not add the ${word}. Is the API running?`))
      setBusy(false)
    }
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement>, last: boolean) => {
    if (e.key === 'Escape') {
      // This box only, not the form.
      e.preventDefault()
      onCancel()
    } else if (last && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      void add()
    }
  }

  return (
    <div className="border-border mb-2 rounded-lg border p-2.5" role="group" aria-label={`New ${word}`}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[10rem] flex-[2]">
          <span className="text-muted-foreground mb-1 block text-xs">New {word}</span>
          <input
            ref={nameRef}
            className="form-input h-9"
            value={name}
            maxLength={50}
            placeholder={`e.g. ${word === 'size' ? 'XL' : 'Teal'}`}
            onChange={(e) => {
              setName(e.target.value)
              setProblem(null)
            }}
            // With no code box after it, Enter here adds it.
            onKeyDown={(e) => keys(e, Boolean(addValue))}
          />
        </label>
        {!addValue && (
          <label className="min-w-[8rem] flex-1">
            <span className="text-muted-foreground mb-1 block text-xs">Short code (optional)</span>
            <input
              className="form-input h-9 font-mono uppercase placeholder:font-sans placeholder:normal-case"
              value={code}
              maxLength={12}
              placeholder="From the name"
              data-enter-own
              onChange={(e) => {
                setCode(e.target.value)
                setProblem(null)
              }}
              onKeyDown={(e) => keys(e, true)}
            />
          </label>
        )}
        <button type="button" className="btn-primary h-9 px-3 text-xs" aria-busy={busy} onClick={() => void add()}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add
        </button>
        <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      <p className="form-help">
        {note ?? 'Added to Masters → Parameters for every item, and ticked here.'}{' '}
        {addValue
          ? 'Its short code is made from the name.'
          : 'The short code goes into the variant’s code; left empty, one is made from the name.'}
      </p>
      {problem && (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-red-400" role="alert">
          <AlertCircle size={13} className="shrink-0" /> {problem}
        </p>
      )}
    </div>
  )
}
