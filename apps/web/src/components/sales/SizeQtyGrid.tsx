'use client'

import { StepInput } from '@/components/ui/StepInput'
import { SizePicker, useSizeChoice } from './SizePicker'

/**
 * One line's pieces, size by size.
 *
 * The sizes come from the style's own size run, so a shirt shows S to XXL and a
 * kids' style shows 2 to 12; two lines on one order can carry different runs.
 * Each box has its size written above it rather than in a column header, for
 * that reason. The total is not typed: it is what the boxes add up to.
 *
 * `layout="grid"` is the phone form: three boxes to a row, big enough for a
 * thumb. `"row"` wraps along a table cell at a desk.
 *
 * `pick` (15 Dec 2026, the owner, on the order forms): a "Sizes" box first to
 * choose the sizes the line needs, and boxes that widen to fill the line for
 * the sizes shown, wrapping on a narrow screen.
 */
export interface SizeOption {
  id: string
  code: string
  label: string
}

export function SizeQtyGrid({
  sizes,
  values,
  onChange,
  layout = 'row',
  disabled = false,
  name,
  pick = false,
}: {
  sizes: SizeOption[]
  values: Record<string, string>
  onChange: (sizeId: string, value: string) => void
  layout?: 'row' | 'grid'
  disabled?: boolean
  /** What the boxes are for, for screen readers: "Line 2". */
  name: string
  /** Choose the sizes shown, and boxes sized to fit them. */
  pick?: boolean
}) {
  const choice = useSizeChoice(pick ? sizes : null, [values])
  /*
   * Left and Right move between the sizes (2 Dec 2026): from the end of a box,
   * Right goes to the next size; from its start, Left goes back. Inside a
   * figure they move the cursor as ever. The box landed on has its figure
   * selected, so typing replaces it. Up and Down still step the figure.
   */
  const step = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const box = e.currentTarget
    const all = box.selectionStart === 0 && box.selectionEnd === box.value.length
    const atEnd = box.selectionStart === box.value.length && box.selectionEnd === box.value.length
    const atStart = box.selectionStart === 0 && box.selectionEnd === 0
    const forward = e.key === 'ArrowRight'
    if (!(all || (forward ? atEnd : atStart))) return
    const boxes = [...(box.closest('[data-size-grid]')?.querySelectorAll<HTMLInputElement>('input') ?? [])]
    const next = boxes[boxes.indexOf(box) + (forward ? 1 : -1)]
    if (!next) return
    e.preventDefault()
    next.focus()
    next.select()
  }

  if (pick && choice.shown) {
    const shown = choice.shown
    return (
      <div className={`flex min-w-0 flex-1 gap-2 ${layout === 'grid' ? 'flex-col' : 'flex-wrap items-end'}`}>
        <SizePicker run={sizes} shown={choice.shownIds} locked={choice.locked} onChange={choice.setShown} label={`${name} sizes`} />
        <div
          data-size-grid
          className={layout === 'grid' ? 'grid grid-cols-3 gap-2' : 'grid min-w-0 flex-1 gap-1.5'}
          // The sizes share the line's width evenly (owner, 16 Dec 2026): 4 sizes or 10, the boxes fill
          // the row; a box narrower than 3¾ rem wraps to a second row instead.
          style={layout === 'grid' ? undefined : { gridTemplateColumns: SHARE }}
        >
          {shown.map((s) => (
            <label key={s.id} className="flex min-w-0 flex-col items-center gap-0.5" title={s.label}>
              <span className="text-muted-foreground text-[10px] font-medium leading-none">{s.code}</span>
              <StepInput
                className={`form-input w-full px-1 text-center tabular-nums ${layout === 'grid' ? 'h-10 text-sm' : 'h-9 text-sm'}`}
                value={values[s.id] ?? ''}
                placeholder="0"
                disabled={disabled}
                onValueChange={(v) => onChange(s.id, v)}
                onKeyDown={step}
                aria-label={`${name}, size ${s.label}`}
              />
            </label>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div
      data-size-grid
      className={layout === 'grid' ? 'grid grid-cols-3 gap-2' : 'grid min-w-0 gap-1.5'}
      style={layout === 'grid' ? undefined : { gridTemplateColumns: SHARE }}
    >
      {sizes.map((s) => (
        <label key={s.id} className="flex min-w-0 flex-col items-center gap-0.5" title={s.label}>
          <span className="text-muted-foreground text-[10px] font-medium leading-none">{s.code}</span>
          <StepInput
            className={`form-input w-full px-1 text-center tabular-nums ${layout === 'grid' ? 'h-10 text-sm' : 'h-9 text-sm'}`}
            value={values[s.id] ?? ''}
            placeholder="0"
            disabled={disabled}
            onValueChange={(v) => onChange(s.id, v)}
            onKeyDown={step}
            aria-label={`${name}, size ${s.label}`}
          />
        </label>
      ))}
    </div>
  )
}

/** The size boxes' columns in a row: an even share of the width each, none narrower than 3¾ rem. */
const SHARE = 'repeat(auto-fit, minmax(3.75rem, 1fr))'

/** What the boxes add up to. Blank and nonsense count as nothing. */
export function sumSizes(values: Record<string, string>): number {
  return Object.values(values).reduce((s, v) => s + (Number(v) || 0), 0)
}
