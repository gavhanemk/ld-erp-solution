'use client'

import { StepInput } from '@/components/ui/StepInput'
import { Dot } from '@/components/purchase/VariantChips'
import type { SizeOption } from './SizeQtyGrid'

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
}: {
  rows: ColourRow[]
  /** The size run; none means the pieces are one figure per colour. */
  run: SizeOption[] | null
  sameRate: boolean
  onSameRate: (same: boolean) => void
  onSize: (key: string, sizeId: string, value: string) => void
  onQty: (key: string, value: string) => void
  onRate: (key: string, value: string) => void
  rateLabel: string
  /** What the boxes are for, for screen readers: "Row 2". */
  name: string
  /** Each colour's rate shown in its row even with "Same rate" on (the colours' BOM prices differ). */
  showRates?: boolean
  /** False: the rates are not the form's to make the same (every colour priced on its BOM). */
  canSameRate?: boolean
}) {
  const rateCol = showRates ?? !sameRate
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

  if (rows.length === 0) {
    return <p className="warn-text text-xs">Pick the colours this order is for in the Colour box above: one or several, or Select all.</p>
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="overflow-x-auto">
        {/* A grid of its own for the keyboard (9 Dec 2026): Enter goes down to the
          same size of the next colour, and past the last colour on to the box after
          the grid; Shift+Enter goes up. */}
        <table className="border-collapse text-xs" data-size-grid data-grid data-grid-end="next">
          <thead>
            <tr>
              <th className={`${th} text-left`}>Colour</th>
              {run
                ? run.map((s) => (
                    <th key={s.id} className={`${th} w-14 text-center`} title={s.label}>
                      {s.code}
                    </th>
                  ))
                : <th className={`${th} w-20 text-right`}>Pieces</th>}
              {run && <th className={`${th} w-16 text-right`}>Pcs</th>}
              {rateCol && <th className={`${th} w-24 text-right`}>{rateLabel} ₹/pc</th>}
              <th className={`${th} w-28 text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} data-colour-row={r.colour} data-grid-row>
                <td className="py-0.5 pr-3">
                  <span className="flex items-center gap-1.5 whitespace-nowrap font-medium" title={r.code}>
                    <Dot name={r.colour} />
                    {r.colour}
                  </span>
                </td>
                {run ? (
                  run.map((s) => (
                    <td key={s.id} className="px-0.5 py-0.5">
                      <StepInput
                        data-cell
                        className="form-input h-8 w-14 px-1 text-center text-xs tabular-nums"
                        value={r.sizes[s.id] ?? ''}
                        placeholder="0"
                        onValueChange={(v) => onSize(r.key, s.id, v)}
                        onKeyDown={step}
                        aria-label={`${name}, ${r.colour}, size ${s.label}`}
                      />
                    </td>
                  ))
                ) : (
                  <td className="px-0.5 py-0.5">
                    <StepInput
                      data-cell
                      className={`form-input h-8 w-20 px-2 text-right text-xs tabular-nums ${r.pieces <= 0 ? 'border-destructive/50' : ''}`}
                      value={r.qty}
                      placeholder="0"
                      onValueChange={(v) => onQty(r.key, v)}
                      onKeyDown={step}
                      aria-label={`${name}, ${r.colour}, pieces`}
                    />
                  </td>
                )}
                {run && (
                  <td className={`px-1 py-0.5 text-right font-semibold tabular-nums ${r.pieces <= 0 ? 'warn-text' : 'text-foreground'}`}>
                    {r.pieces.toLocaleString('en-IN')}
                  </td>
                )}
                {rateCol && (r.rateLocked ? (
                  <td className="text-foreground px-1 py-0.5 text-right tabular-nums" title="The BOM's price for this colour">
                    {r.rate.trim() ? inr(Number(r.rate)) : '—'}
                  </td>
                ) : (
                  <td className="px-0.5 py-0.5">
                    <StepInput
                      data-cell
                      decimals
                      className={`form-input h-8 w-24 px-2 text-right text-xs tabular-nums ${r.rate.trim() === '' ? 'border-destructive/50' : ''}`}
                      value={r.rate}
                      placeholder="0.00"
                      onValueChange={(v) => onRate(r.key, v)}
                      onKeyDown={step}
                      aria-label={`${name}, ${r.colour}, ${rateLabel}`}
                    />
                  </td>
                ))}
                <td className="text-foreground px-1 py-0.5 text-right tabular-nums">{r.amount ? inr(r.amount) : '—'}</td>
              </tr>
            ))}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr className="border-border border-t">
                <td className="text-muted-foreground py-1 pr-3 text-[11px] font-semibold">{rows.length} colours</td>
                {run ? run.map((s) => (
                  <td key={s.id} className="text-muted-foreground px-1 py-1 text-center tabular-nums">
                    {rows.reduce((t, r) => t + (Number(r.sizes[s.id]) || 0), 0) || ''}
                  </td>
                )) : <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{pieces.toLocaleString('en-IN')}</td>}
                {run && <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{pieces.toLocaleString('en-IN')}</td>}
                {rateCol && <td />}
                <td className="text-foreground px-1 py-1 text-right font-semibold tabular-nums">{amount ? inr(amount) : '—'}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {rows.length > 1 && canSameRate && (
        <label className="text-muted-foreground flex w-fit cursor-pointer items-center gap-1.5 text-[11px]">
          <input type="checkbox" className="accent-primary h-3.5 w-3.5" checked={sameRate} onChange={(e) => onSameRate(e.target.checked)} />
          Same rate for all colours
        </label>
      )}
    </div>
  )
}
