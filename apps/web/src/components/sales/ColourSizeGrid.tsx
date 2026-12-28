'use client'

import { X } from 'lucide-react'
import { StepInput } from '@/components/ui/StepInput'
import { Dot } from '@/components/purchase/VariantChips'
import type { SizeOption } from './SizeQtyGrid'
import { SizePicker, useSizeChoice } from './SizePicker'

export interface ColourRow {
  key: string
  colour: string
  code: string
  /** Pieces by size id; with no size run, `qty` instead. */
  sizes: Record<string, string>
  qty: string
  /** What the row adds up to. */
  pieces: number
  rate: string
  amount: number
  /** The rate is the BOM's, shown here and changed on the BOM (a quotation). */
  rateLocked?: boolean
  /** The only sizes this colour takes (a manufacturing order's line takes its sales order line's); others show a dash. */
  only?: string[]
  /** A note under a size's box, by size id ("of 30" left to make); `qty` for the single pieces box. */
  hints?: Record<string, string>
  /** Boxes to mark, by size id (more than is left to make); `qty` for the single pieces box. */
  marked?: Record<string, boolean>
}

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * A garment's colours on its sales order line, by size (9 Dec 2026, the
 * owner): a row per colour picked, a column per size of the run, the pieces
 * and amount of each colour, and the line's total. One rate for every colour
 * unless "Same rate for all colours" is switched off — then each colour's
 * rate is typed in its row.
 *
 * Left and Right move along a row's boxes, as in the single-line size boxes;
 * Enter goes down a size's column; Up and Down still step the figure.
 *
 * The sizes shown are chosen in "Sizes" above the grid, and the boxes widen to
 * fill the line for the sizes shown (15 Dec 2026, the owner). The same grid
 * serves a manufacturing order with `money` off: no rates or amounts, and
 * `extra` for what else each colour needs (its finished item and BOM).
 *
 * With `onRemove`, each colour row ends in an × that takes that colour off the
 * line (16 Dec 2026, the owner: unticking it in the Colours box was not found).
 */
export function ColourSizeGrid({
  rows,
  run,
  sameRate,
  onSameRate,
  onSize,
  onQty,
  onRate,
  rateLabel,
  name,
  showRates,
  canSameRate = true,
  money = true,
  extra,
  disabled = false,
  empty,
  onRemove,
  pickerInHead = false,
  totals = true,
}: {
  rows: ColourRow[]
  /** The size run; none means the pieces are one figure per colour. */
  run: SizeOption[] | null
  sameRate?: boolean
  onSameRate?: (same: boolean) => void
  onSize: (key: string, sizeId: string, value: string) => void
  onQty: (key: string, value: string) => void
  onRate?: (key: string, value: string) => void
  rateLabel?: string
  /** What the boxes are for, for screen readers: "Row 2". */
  name: string
  /** Each colour's rate shown in its row even with "Same rate" on (the colours' BOM prices differ). */
  showRates?: boolean
  /** False: the rates are not the form's to make the same (every colour priced on its BOM). */
  canSameRate?: boolean
  /** Rates and amounts (an order, a quotation); off for a manufacturing order. */
  money?: boolean
  /** One more column, after the pieces: its heading and what each colour's cell shows. */
  extra?: { head: string; cell: (key: string) => React.ReactNode }
  disabled?: boolean
  /** What to say while no colour is picked. */
  empty?: string
  /** Takes a colour off the line: its row's ×. */
  onRemove?: (key: string) => void
  /** The Sizes picker in the colour column's heading, in line with the sizes (the sales order, 28 Dec 2026). */
  pickerInHead?: boolean
  /** The "N colours" totals row under the colours. */
  totals?: boolean
}) {
  const choice = useSizeChoice(run, rows.map((r) => r.sizes))
  const shown = choice.shown
  const rateCol = money && (showRates ?? !sameRate)
  const step = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const box = e.currentTarget
    const all = box.selectionStart === 0 && box.selectionEnd === box.value.length
    const atEnd = box.selectionStart === box.value.length && box.selectionEnd === box.value.length
    const atStart = box.selectionStart === 0 && box.selectionEnd === 0
    const forward = e.key === 'ArrowRight'
    if (!(all || (forward ? atEnd : atStart))) return
    const boxes = [...(box.closest('[data-size-grid]')?.querySelectorAll<HTMLInputElement>('input[data-cell]') ?? [])]
    const next = boxes[boxes.indexOf(box) + (forward ? 1 : -1)]
    if (!next) return
    e.preventDefault()
    next.focus()
    next.select()
  }

  const pieces = rows.reduce((s, r) => s + r.pieces, 0)
  const amount = rows.reduce((s, r) => s + r.amount, 0)
  const th = 'text-muted-foreground px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider'
  const box = 'form-input h-9 w-full min-w-[3.25rem] px-1 text-center text-sm tabular-nums'
  // With sizes, the size columns share the row's width evenly (owner, 16 Dec 2026), each at least
  // 3¾ rem: narrower than that the grid scrolls sideways rather than squeezing. Without sizes, the
  // grid is no wider than its boxes need.
  const fixedRem = 10 + 6 + (rateCol ? 7 : 0) + (money ? 9 : 0) + (extra ? 16 : 0) + (onRemove ? 2.5 : 0)
  const maxRem = 9 + 7 + (rateCol ? 8 : 0) + (money ? 8 : 0) + (extra ? 16 : 0)

  if (rows.length === 0) {
    return <p className="warn-text text-xs">{empty ?? 'Pick the colours this order is for in the Colour box above: one or several, or Select all.'}</p>
  }

  const hint = (text: string | undefined) => (text ? <span className="text-muted-foreground mt-0.5 block text-center text-[10px] leading-none tabular-nums">{text}</span> : null)

  return (
    <div className="min-w-0 space-y-1.5">
      {run && shown && !pickerInHead && (
        <SizePicker run={run} shown={choice.shownIds} locked={choice.locked} onChange={choice.setShown} label={`${name} sizes`} />
      )}
      <div className="overflow-x-auto">
        {/* A grid of its own for the keyboard (9 Dec 2026): Enter goes down to the
          same size of the next colour, and past the last colour on to the box after
          the grid; Shift+Enter goes up. */}
        <table
          className={`w-full border-collapse text-xs ${shown ? 'table-fixed' : ''}`}
          style={shown ? { minWidth: `${fixedRem + shown.length * 3.75}rem` } : { maxWidth: `${maxRem}rem` }}
          data-size-grid
          data-grid
          data-grid-end="next"
        >
          <thead>
            <tr>
              {pickerInHead && run && shown ? (
                <th className="w-40 px-1 pb-1.5 pr-3 text-left align-bottom font-normal">
                  <SizePicker run={run} shown={choice.shownIds} locked={choice.locked} onChange={choice.setShown} label={`${name} sizes`} />
                </th>
              ) : (
                <th className={`${th} ${shown ? 'w-40' : 'w-[1%] whitespace-nowrap'} pr-3 text-left`}>Colour</th>
              )}
              {shown
                ? shown.map((s) => (
                    <th key={s.id} className={`${th} text-center`} title={s.label}>
                      {s.code}
                    </th>
                  ))
                : <th className={`${th} w-28 text-right`}>Pieces</th>}
              {shown && <th className={`${th} w-24 text-right`}>Pcs</th>}
              {rateCol && <th className={`${th} w-28 text-right`}>{rateLabel} ₹/pc</th>}
              {money && <th className={`${th} w-36 text-right`}>Amount</th>}
              {extra && <th className={`${th} w-64 pl-3 text-left`}>{extra.head}</th>}
              {onRemove && <th className={`${th} w-10`} aria-label="Remove" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} data-colour-row={r.colour} data-grid-row>
                <td className="py-0.5 pr-3 align-top">
                  <span className="flex h-9 min-w-0 items-center gap-1.5 whitespace-nowrap font-medium" title={r.code ? `${r.colour} · ${r.code}` : r.colour}>
                    <Dot name={r.colour} />
                    <span className="truncate">{r.colour}</span>
                  </span>
                </td>
                {shown ? (
                  shown.map((s) => (
                    <td key={s.id} className="px-0.5 py-0.5 align-top">
                      {r.only && !r.only.includes(s.id) ? (
                        <span className="text-muted-foreground flex h-9 items-center justify-center" title={`${r.colour} has no ${s.code}`}>
                          —
                        </span>
                      ) : (
                        <>
                          <StepInput
                            data-cell
                            className={`${box} ${r.marked?.[s.id] ? 'border-primary/60' : ''}`}
                            value={r.sizes[s.id] ?? ''}
                            placeholder="0"
                            disabled={disabled}
                            onValueChange={(v) => onSize(r.key, s.id, v)}
                            onKeyDown={step}
                            aria-label={`${name}, ${r.colour}, size ${s.label}`}
                          />
                          {hint(r.hints?.[s.id])}
                        </>
                      )}
                    </td>
                  ))
                ) : (
                  <td className="px-0.5 py-0.5 align-top">
                    <StepInput
                      data-cell
                      className={`form-input h-9 w-full px-2 text-right text-sm tabular-nums ${r.pieces <= 0 && money ? 'border-destructive/50' : ''} ${r.marked?.qty ? 'border-primary/60' : ''}`}
                      value={r.qty}
                      placeholder="0"
                      disabled={disabled}
                      onValueChange={(v) => onQty(r.key, v)}
                      onKeyDown={step}
                      aria-label={`${name}, ${r.colour}, pieces`}
                    />
                    {hint(r.hints?.qty)}
                  </td>
                )}
                {shown && (
                  <td className={`px-1 py-0.5 align-top`}>
                    <span className={`flex h-9 items-center justify-end font-semibold tabular-nums ${r.pieces <= 0 ? 'warn-text' : 'text-foreground'}`}>{r.pieces.toLocaleString('en-IN')}</span>
                  </td>
                )}
                {rateCol && (r.rateLocked ? (
                  <td className="text-foreground px-1 py-0.5 text-right align-top tabular-nums" title="The BOM's price for this colour">
                    <span className="flex h-9 items-center justify-end">{r.rate.trim() ? inr(Number(r.rate)) : '—'}</span>
                  </td>
                ) : (
                  <td className="px-0.5 py-0.5 align-top">
                    <StepInput
                      data-cell
                      decimals
                      className={`form-input h-9 w-full px-2 text-right text-sm tabular-nums ${r.rate.trim() === '' ? 'border-destructive/50' : ''}`}
                      value={r.rate}
                      placeholder="0.00"
                      disabled={disabled}
                      onValueChange={(v) => onRate?.(r.key, v)}
                      onKeyDown={step}
                      aria-label={`${name}, ${r.colour}, ${rateLabel}`}
                    />
                  </td>
                ))}
                {money && (
                  <td className="text-foreground px-1 py-0.5 text-right align-top tabular-nums">
                    <span className="flex h-9 items-center justify-end">{r.amount ? inr(r.amount) : '—'}</span>
                  </td>
                )}
                {extra && <td className="py-0.5 pl-3 align-top">{extra.cell(r.key)}</td>}
                {onRemove && (
                  <td className="py-0.5 align-top">
                    <div className="flex h-9 items-center justify-center">
                      <button
                        type="button"
                        tabIndex={-1}
                        disabled={disabled}
                        className="btn-ghost text-muted-foreground hover:text-destructive p-1.5"
                        aria-label={`Remove ${r.colour}`}
                        title={`Take ${r.colour} off this line`}
                        onClick={() => {
                          if (r.pieces > 0 && !window.confirm(`Take ${r.colour} off this line? Its ${r.pieces.toLocaleString('en-IN')} pcs go with it.`)) return
                          onRemove(r.key)
                        }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          {totals && rows.length > 1 && (
            <tfoot>
              <tr className="border-border border-t">
                <td className="text-muted-foreground py-1 pr-3 text-[11px] font-semibold">{rows.length} colours</td>
                {shown ? shown.map((s) => (
                  <td key={s.id} className="text-muted-foreground px-1 py-1 text-center tabular-nums">
                    {rows.reduce((t, r) => t + (Number(r.sizes[s.id]) || 0), 0) || ''}
                  </td>
                )) : <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{pieces.toLocaleString('en-IN')}</td>}
                {shown && <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{pieces.toLocaleString('en-IN')}</td>}
                {rateCol && <td />}
                {money && <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{amount ? inr(amount) : '—'}</td>}
                {extra && <td />}
                {onRemove && <td />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {money && rows.length > 1 && canSameRate && onSameRate && (
        <label className="text-muted-foreground flex w-fit cursor-pointer items-center gap-1.5 text-[11px]">
          <input type="checkbox" className="accent-primary h-3.5 w-3.5" checked={!!sameRate} onChange={(e) => onSameRate(e.target.checked)} />
          Same rate for all colours
        </label>
      )}
    </div>
  )
}
