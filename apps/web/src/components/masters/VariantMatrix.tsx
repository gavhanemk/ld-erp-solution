'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, CheckCheck, Loader2, Plus, X } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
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
    if (readOnly) return
    if (v.isActive) onChange({ ...value, off: value.off.includes(v.id) ? value.off.filter((x) => x !== v.id) : [...value.off, v.id] })
    else onChange({ ...value, on: value.on.includes(v.id) ? value.on.filter((x) => x !== v.id) : [...value.on, v.id] })
  }

  const shared = { parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, lookup, have, fresh, added, madeWhen, showHas, offs, ons, toggleHeld }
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
}

const lower = (p: Parameter) => p.name.toLowerCase()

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

function Grid({ parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, fresh, added, madeWhen, showHas, offs, ons, toggleHeld }: Shared) {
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

  // Rows and columns shown: what its variants have and what is ticked, plus any added here.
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

  // A new item starts with both pickers open: there is nothing on the grid yet.
  const [addingRows, setAddingRows] = useState(!readOnly && rowIds.length === 0)
  const [addingCols, setAddingCols] = useState(!readOnly && colIds.length === 0)

  /**
   * Ticks (or unticks) the new cells among these. Ticking also keeps any it
   * has that were unticked here; it never switches back on one switched off
   * before (that is ticked by itself), nor does unticking switch any off.
   */
  const setCells = (cells: Array<[string, string]>, on: boolean) => {
    const these = new Set(cells.map(([r, c]) => at(r, c)))
    const rest = value.add.filter((c) => !these.has(keyOf(c)))
    const kept = cells.map(([r, c]) => held.get(at(r, c))?.id).filter((x): x is string => Boolean(x))
    onChange(
      on
        ? { ...value, add: [...rest, ...cells.filter(([r, c]) => !held.has(at(r, c))).map(([r, c]) => ({ [rowP.id]: r, [colP.id]: c }))], off: value.off.filter((id) => !kept.includes(id)) }
        : { ...value, add: rest },
    )
  }
  const open = (cells: Array<[string, string]>) => cells.filter(([r, c]) => !held.has(at(r, c)))
  const allOn = (cells: Array<[string, string]>) => open(cells).length > 0 && open(cells).every(([r, c]) => ticked.has(at(r, c)))
  const rowCells = (r: string): Array<[string, string]> => cols.map((c) => [r, c.id])
  const colCells = (c: string): Array<[string, string]> => rows.map((r) => [r.id, c])
  const everyCell = rows.flatMap((r) => rowCells(r.id))

  const addRow = (id: string) => setRowIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
  const addCol = (id: string) => setColIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
  // A row or column with nothing made in it can be taken off the grid again; its ticks go with it.
  const dropRow = (id: string) => {
    setRowIds((ids) => ids.filter((x) => x !== id))
    onChange({ ...value, add: value.add.filter((c) => c[rowP.id] !== id) })
  }
  const dropCol = (id: string) => {
    setColIds((ids) => ids.filter((x) => x !== id))
    onChange({ ...value, add: value.add.filter((c) => c[colP.id] !== id) })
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

  const has = showHas && variants.length ? (
    <span className="text-foreground font-medium">
      Has {variants.length}
      {variants.some((v) => !v.isActive) ? ` (${variants.filter((v) => !v.isActive).length} switched off)` : ''}.{' '}
    </span>
  ) : null
  const nothing = !rows.length || !cols.length
    ? `Add the ${lower(rowP)}s and ${lower(colP)}s it comes in, then tick each combination to make.`
    : variants.length
      ? `Tick a cell it doesn’t have yet to add that ${lower(rowP)} and ${lower(colP)}; untick one it has to switch it off.`
      : `Nothing ticked: saved as one item with no ${lower(rowP)}s or ${lower(colP)}s. Tick a cell for each combination it comes in.`

  return (
    <div className="border-border space-y-3 rounded-lg border p-3" role="group" aria-label={`${rowP.name} × ${colP.name}`}>
      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {rows.length > 0 && cols.length > 0 && (
              <button
                type="button"
                className="btn-secondary h-8 gap-1.5 px-3 text-xs"
                onClick={() => setCells(everyCell, true)}
                title={`Tick every ${lower(rowP)} in every ${lower(colP)} shown; a variant switched off before stays off until its own cell is ticked`}
              >
                <CheckCheck size={13} /> Select all combinations
              </button>
            )}
            {hasChanges(value) && (
              <button type="button" className="btn-ghost h-8 px-2.5 text-xs" onClick={() => onChange({ ...NO_CHANGES, ...(value.extend ? { extend: value.extend } : {}) })} title="Untick every new cell and undo every switch off or on">
                Clear changes
              </button>
            )}
            <span className="text-muted-foreground text-xs tabular-nums" aria-live="polite">
              {fresh.length} new ticked{variants.length ? ` · ${variants.length} made` : ''}
              {offs.length ? ` · ${offs.length} to switch off` : ''}
              {ons.length ? ` · ${ons.length} to switch on` : ''}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className="btn-ghost text-primary h-8 gap-1 px-2 text-xs" aria-expanded={addingRows} onClick={() => setAddingRows((x) => !x)}>
              <Plus size={13} /> {rowP.name}
            </button>
            <button type="button" className="btn-ghost text-primary h-8 gap-1 px-2 text-xs" aria-expanded={addingCols} onClick={() => setAddingCols((x) => !x)}>
              <Plus size={13} /> {colP.name}
            </button>
          </div>
        </div>
      )}

      {addingRows && (
        <AddValues
          parameter={rowP}
          where="row"
          candidates={(lists[rowP.id] ?? []).filter((v) => !rowIds.includes(v.id))}
          mayAdd={mayAddValues}
          onPick={(v) => addRow(v.id)}
          onNew={(v) => {
            added(rowP, v)
            addRow(v.id)
          }}
          onDone={() => setAddingRows(false)}
        />
      )}
      {addingCols && (
        <AddValues
          parameter={colP}
          where="column"
          candidates={(lists[colP.id] ?? []).filter((v) => !colIds.includes(v.id))}
          mayAdd={mayAddValues}
          onPick={(v) => addCol(v.id)}
          onNew={(v) => {
            added(colP, v)
            addCol(v.id)
          }}
          onDone={() => setAddingCols(false)}
        />
      )}

      {rows.length > 0 && cols.length > 0 ? (
        // The grid scrolls in its own box on a narrow screen; the page never does.
        <div className="border-border max-w-full overflow-x-auto rounded-lg border">
          <table ref={table} className="text-sm" aria-label={`${rowP.name} × ${colP.name}`}>
            <thead>
              <tr className="bg-muted/40">
                <th scope="col" className="text-muted-foreground px-3 py-2 text-left text-xs font-medium">
                  {rowP.name} \ {colP.name}
                </th>
                {cols.map((c) => {
                  const cells = colCells(c.id)
                  const on = allOn(cells)
                  return (
                    <th key={c.id} scope="col" className="border-border min-w-[5.5rem] border-l px-2 py-1.5 text-center align-top font-medium">
                      <div className="text-foreground whitespace-nowrap text-sm">{c.name}</div>
                      {c.code.toLowerCase() !== c.name.toLowerCase() && <div className="text-muted-foreground font-mono text-[10px] font-normal">{c.code}</div>}
                      {!readOnly && (
                        <div className="mt-0.5 flex items-center justify-center gap-0.5">
                          {open(cells).length > 0 && (
                            <button
                              type="button"
                              className={`btn-ghost h-6 px-1 py-0 ${on ? 'text-primary' : 'text-muted-foreground'}`}
                              aria-pressed={on}
                              aria-label={`${on ? 'Untick' : 'Tick'} every ${lower(rowP)} in ${c.name}`}
                              title={`${on ? 'Untick' : 'Tick'} every ${lower(rowP)} in ${c.name}`}
                              onClick={() => setCells(cells, !on)}
                            >
                              <CheckCheck size={13} />
                            </button>
                          )}
                          {!heldCols.has(c.id) && (
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground h-6 px-1 py-0"
                              aria-label={`Take ${c.name} off the grid`}
                              title={`Take ${c.name} off the grid (nothing is made in it)`}
                              onClick={() => dropCol(c.id)}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => {
                const cells = rowCells(r.id)
                const on = allOn(cells)
                return (
                  <tr key={r.id} className="border-border border-t">
                    <th scope="row" className="px-3 py-1.5 text-left font-medium">
                      <div className="flex items-center gap-1.5">
                        <span className="text-foreground whitespace-nowrap">{r.name}</span>
                        {r.code.toLowerCase() !== r.name.toLowerCase() && <span className="text-muted-foreground font-mono text-[10px] font-normal">{r.code}</span>}
                        {!readOnly && (
                          <span className="ml-auto flex items-center gap-0.5 pl-1">
                            {open(cells).length > 0 && (
                              <button
                                type="button"
                                className={`btn-ghost h-6 px-1 py-0 ${on ? 'text-primary' : 'text-muted-foreground'}`}
                                aria-pressed={on}
                                aria-label={`${on ? 'Untick' : 'Tick'} every ${lower(colP)} for ${r.name}`}
                                title={`${on ? 'Untick' : 'Tick'} every ${lower(colP)} for ${r.name}`}
                                onClick={() => setCells(cells, !on)}
                              >
                                <CheckCheck size={13} />
                              </button>
                            )}
                            {!heldRows.has(r.id) && (
                              <button
                                type="button"
                                className="btn-ghost text-muted-foreground h-6 px-1 py-0"
                                aria-label={`Take ${r.name} off the grid`}
                                title={`Take ${r.name} off the grid (nothing is made in it)`}
                                onClick={() => dropRow(r.id)}
                              >
                                <X size={12} />
                              </button>
                            )}
                          </span>
                        )}
                      </div>
                    </th>
                    {cols.map((c, ci) => {
                      const h = held.get(at(r.id, c.id))
                      const change = h ? changeOf(h, value) : null
                      // A variant it has is ticked while it is (or will be) in use.
                      const isOn = h ? (h.isActive ? change !== 'off' : change === 'on') : ticked.has(at(r.id, c.id))
                      const label = `${r.name}, ${c.name}`
                      return (
                        <td
                          key={c.id}
                          className={`border-border border-l px-2 py-1.5 text-center align-top ${h && !isOn ? 'opacity-50' : ''} ${(!h && isOn) || change === 'on' ? 'bg-primary/5' : ''}`}
                          title={h ? heldTitle(h, change) : `${label}${isOn ? ': made on save' : ''}`}
                        >
                          <label className={`inline-flex flex-col items-center gap-0.5 ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}>
                            <input
                              type="checkbox"
                              className="accent-primary h-4 w-4"
                              checked={isOn}
                              disabled={readOnly}
                              aria-label={label}
                              data-cell={`${ri}-${ci}`}
                              data-held={h ? (h.isActive ? 'on' : 'off') : undefined}
                              data-change={change ?? undefined}
                              onChange={(e) => (h ? toggleHeld(h) : setCells([[r.id, c.id]], e.target.checked))}
                              onKeyDown={(e) => move(e, ri, ci)}
                            />
                            {h ? (
                              <span className={`text-muted-foreground max-w-[9rem] truncate font-mono text-[10px] leading-tight ${change === 'off' ? 'line-through' : ''}`}>
                                {h.code}
                                {!h.isActive && !change && <span className="ml-1 font-sans font-medium">off</span>}
                              </span>
                            ) : (
                              isOn && <span className="text-primary text-[10px] font-medium leading-tight">new</span>
                            )}
                            {change === 'off' && <span className="text-[10px] font-medium leading-tight text-red-400">switch off</span>}
                            {change === 'on' && <span className="text-primary text-[10px] font-medium leading-tight">switch on</span>}
                          </label>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="border-border text-muted-foreground rounded-lg border border-dashed px-3 py-4 text-center text-sm">
          {!rows.length && !cols.length
            ? `No ${lower(rowP)}s or ${lower(colP)}s on the grid yet.`
            : !rows.length
              ? `Add a ${lower(rowP)} to start the grid.`
              : `Add a ${lower(colP)} to start the grid.`}
        </div>
      )}

      <div className="border-border/70 border-t pt-2.5">
        <Preview fresh={fresh} parentCode={parentCode} has={has} nothing={nothing} madeWhen={madeWhen} offs={offs} ons={ons} />
      </div>
    </div>
  )
}

/** Values to add as rows or columns: the Parameter Master's not on the grid yet, or a new one. */
function AddValues({
  parameter,
  where,
  candidates,
  mayAdd,
  onPick,
  onNew,
  onDone,
}: {
  parameter: Parameter
  where: 'row' | 'column'
  candidates: Value[]
  mayAdd: boolean
  onPick: (v: Value) => void
  onNew: (v: Value) => void
  onDone: () => void
}) {
  const [newOpen, setNewOpen] = useState(false)
  const word = lower(parameter)
  return (
    <div className="border-border bg-muted/20 rounded-lg border p-2.5" role="group" aria-label={`Add ${word}s`}>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">
          Add {word}s <span className="font-normal normal-case tracking-normal">— each a {where}, nothing ticked</span>
        </p>
        <div className="flex items-center gap-1">
          {mayAdd && !newOpen && (
            <button type="button" className="btn-ghost text-primary h-6 gap-1 px-1.5 py-0 text-xs" onClick={() => setNewOpen(true)} title={`Add a ${word} to Masters → Parameters`}>
              <Plus size={12} /> New {word}
            </button>
          )}
          <button type="button" className="btn-ghost h-6 px-1.5 py-0 text-xs" onClick={onDone}>
            Done
          </button>
        </div>
      </div>
      {newOpen && (
        <NewValueBox
          parameter={parameter}
          onAdded={(v) => {
            onNew(v)
            setNewOpen(false)
          }}
          onCancel={() => setNewOpen(false)}
          note={`Added to Masters → Parameters for every item, and put on the grid as a ${where} with nothing ticked.`}
        />
      )}
      {candidates.length ? (
        <div className="flex flex-wrap gap-1.5">
          {candidates.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => onPick(v)}
              title={`Add ${v.name} (${v.code}) as a ${where}`}
              className="border-border text-muted-foreground hover:border-primary/40 hover:text-foreground flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors"
            >
              <Plus size={11} />
              {v.name}
              <span className="font-mono text-[10px]">{v.code}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">Every {word} in Masters → Parameters is on the grid.</p>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------------------
 * One parameter: a chip per value, each one variant
 * ------------------------------------------------------------------------- */

function Chips({ parentCode, parameters, variants, value, onChange, readOnly, mayAddValues, lists, fresh, added, madeWhen, showHas, offs, ons, toggleHeld }: Shared) {
  const p = parameters[0]
  const word = lower(p)
  const [adding, setAdding] = useState(false)
  const newButton = useRef<HTMLButtonElement>(null)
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
  const toggle = (id: string) => {
    if (readOnly) return
    const h = held.get(id)
    if (h) return toggleHeld(h)
    onChange({ ...value, add: ticked.has(id) ? value.add.filter((c) => c[p.id] !== id) : [...value.add, { [p.id]: id }] })
  }
  const chips = lists[p.id] ?? []
  const names = variants.map((v) => `${v.values[p.id]?.name ?? '—'}${v.isActive ? '' : ' (switched off)'}`)
  const count = chips.filter((v) => isOn(v.id)).length

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      <div>
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">{p.name}</p>
          {mayAddValues && !readOnly && !adding && (
            <button
              ref={newButton}
              type="button"
              className="btn-ghost text-primary h-6 gap-1 px-1.5 py-0 text-xs"
              onClick={() => setAdding(true)}
              title={`Add a ${word} to Masters → Parameters and tick it here`}
            >
              <Plus size={12} /> New {word}
            </button>
          )}
          <span className={`ml-auto text-xs tabular-nums ${count ? 'text-foreground' : 'text-muted-foreground'}`}>{count} ticked</span>
        </div>
        {adding && (
          <NewValueBox
            parameter={p}
            onAdded={(v) => {
              added(p, v)
              onChange({ ...value, add: [...value.add.filter((c) => c[p.id] !== v.id), { [p.id]: v.id }] })
              setAdding(false)
              requestAnimationFrame(() => newButton.current?.focus())
            }}
            onCancel={() => {
              setAdding(false)
              requestAnimationFrame(() => newButton.current?.focus())
            }}
          />
        )}
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={p.name}>
          {chips.map((v) => {
            const h = held.get(v.id)
            const change = h ? changeOf(h, value) : null
            const on = isOn(v.id)
            return (
              <button
                key={v.id}
                type="button"
                aria-pressed={on}
                aria-disabled={readOnly || undefined}
                data-held={h ? (h.isActive ? 'on' : 'off') : undefined}
                data-change={change ?? undefined}
                onClick={() => toggle(v.id)}
                title={h ? heldTitle(h, change) : `${v.name} (${v.code})`}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                  on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                } ${h && !on ? 'opacity-50' : ''}`}
              >
                {on && <Check size={12} className="text-primary" />}
                <span className={change === 'off' ? 'line-through' : undefined}>{v.name}</span>
                <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                {change === 'off' && <span className="text-[10px] font-medium text-red-400">switch off</span>}
                {change === 'on' && <span className="text-primary text-[10px] font-medium">switch on</span>}
                {h && !h.isActive && !change && <span className="text-[10px] font-medium">off</span>}
              </button>
            )
          })}
          {chips.length === 0 && <p className="text-muted-foreground text-sm">No {word}s in Masters → Parameters yet.</p>}
        </div>
      </div>
      <div className="border-border/70 border-t pt-2.5">
        <Preview
          fresh={fresh}
          parentCode={parentCode}
          madeWhen={madeWhen}
          has={
            showHas && variants.length ? (
              <>
                <span className="text-foreground font-medium">Has {variants.length}:</span> {named(names)}.{' '}
              </>
            ) : null
          }
          offs={offs}
          ons={ons}
          nothing={
            variants.length
              ? `Nothing new to make — tick a ${word} it doesn’t have yet.`
              : `Leave them all unticked for one item with no ${word}s. Each ${word} ticked is one variant.`
          }
        />
      </div>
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
}: {
  parameter: Parameter
  onAdded: (v: Value) => void
  onCancel: () => void
  note?: string
}) {
  const [name, setName] = useState('')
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
      const r = await api.post<{ data: Value }>('/masters/parameter-values', { parameterId: parameter.id, name: typed, ...(code.trim() ? { code: code.trim() } : {}) })
      onAdded({ id: r.data.id, name: r.data.name, code: r.data.code })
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
            onKeyDown={(e) => keys(e, false)}
          />
        </label>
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
        <button type="button" className="btn-primary h-9 px-3 text-xs" aria-busy={busy} onClick={() => void add()}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add
        </button>
        <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      <p className="form-help">
        {note ?? 'Added to Masters → Parameters for every item, and ticked here.'} The short code goes into the variant&apos;s code; left empty, one is made from the
        name.
      </p>
      {problem && (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-red-400" role="alert">
          <AlertCircle size={13} className="shrink-0" /> {problem}
        </p>
      )}
    </div>
  )
}
