'use client'

import { useMemo } from 'react'
import { Check, Play, RotateCcw } from 'lucide-react'
import { presetFor, presets, ymd } from '@/lib/period'
import { SmartSelect } from '@/components/ui/SmartSelect'

/**
 * The filter bar above a report — one row of it.
 *
 * It was a stacked form: presets on their own line, a date range under them,
 * then a grid of labelled fields each with a line of help beneath. Correct,
 * and it took half the screen before a single figure appeared. On a report the
 * filters are the question, not the answer; they belong on one band at the top
 * that can be read across in a second and then ignored.
 *
 * Nothing was dropped to get there. The named periods became a dropdown, the
 * stacked labels went into the controls themselves — a select that says "All
 * suppliers" needs no caption over it — and every line of help became the
 * control's tooltip. One row since 15 Dec 2026 (owner): every box shows what is
 * set in it, so the strip of chips that repeated them under the bar went.
 */

export interface Filter {
  key: string
  label: string
  type: 'date' | 'select' | 'text' | 'boolean'
  required?: boolean
  optionsFrom?: string
  options?: Array<{ value: string; label: string }>
  /** What choosing nothing means, when it is not "All …". */
  emptyLabel?: string
  /** A box wide enough for long choices. */
  wide?: boolean
  help?: string
}

type Values = Record<string, string>

/** One choice from a master list. */
export interface FilterOption {
  id: string
  name: string
  /** Under the name in the list, and searched: an item's code, design and colour. */
  sub?: string
  /** An item's design and colour, which its chip names it with. */
  shade?: string
}

/* The presets and the financial-year rule live in `@/lib/period` — the notes
   screens offer the same ones, and two copies would have been two definitions
   of the financial year. */


/**
 * "All suppliers", "All statuses" — the caption, moved inside the control.
 *
 * A select whose empty option names what it filters does not need a label
 * above it, and that label was costing a whole row of the page.
 */
function plural(label: string): string {
  const l = label.toLowerCase()
  if (l.endsWith('s')) return `${l}es`
  if (l.endsWith('y')) return `${l.slice(0, -1)}ies`
  return `${l}s`
}

export function FilterBar({
  filters,
  values,
  applied,
  options,
  onChange,
  onRun,
  loading,
}: {
  filters: Filter[]
  values: Values
  /** What the result on screen was actually built from. */
  applied: Values
  options: Record<string, FilterOption[]>
  onChange: (next: Values) => void
  onRun: () => void
  loading: boolean
}) {
  const dated = filters.some((f) => f.key === 'from') && filters.some((f) => f.key === 'to')
  const rest = filters.filter((f) => !(dated && (f.key === 'from' || f.key === 'to')))

  const set = (key: string, value: string) => onChange({ ...values, [key]: value })

  /** Which named period the current dates are, if they are one. */
  const activePreset = presetFor(values.from ?? '', values.to ?? '')

  // Whether anything is set, for the button that clears every filter.
  const anySet = filters.some((f) => Boolean(values[f.key]))

  const clear = (keys: string[]) => {
    const next = { ...values }
    for (const k of keys) delete next[k]
    onChange(next)
  }

  // Whether what is on screen still answers the question the bar is asking.
  const dirty = useMemo(() => {
    const tidy = (v: Values) =>
      JSON.stringify(
        Object.entries(v)
          .filter(([, x]) => x)
          .sort(([a], [b]) => a.localeCompare(b))
      )
    return tidy(values) !== tidy(applied)
  }, [values, applied])

  const missing = filters.filter((f) => f.required && !values[f.key]).map((f) => f.label)

  // One row (owner, 15 Dec 2026): compact boxes; a screen too narrow for them scrolls the row sideways.
  const CONTROL = 'form-input h-8 shrink-0 px-2 text-xs'

  /** One control, captioned by itself. Help rides as the tooltip. */
  const field = (f: Filter) => {
    if (f.type === 'boolean') {
      const on = values[f.key] === 'true'
      return (
        <button
          key={f.key}
          type="button"
          title={f.help}
          onClick={() => set(f.key, on ? '' : 'true')}
          aria-pressed={on}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs whitespace-nowrap transition-colors ${
            on
              ? 'border-primary/40 bg-primary/10 text-foreground'
              : 'border-border text-muted-foreground hover:border-primary/30'
          }`}
        >
          <span
            className={`flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border ${
              on ? 'border-primary bg-primary' : 'border-border'
            }`}
          >
            {on && <Check size={9} className="text-primary-foreground" />}
          </span>
          {f.label}
        </button>
      )
    }

    if (f.type === 'select') {
      return (
        <SmartSelect
          key={f.key}
          title={f.help}
          aria-label={f.label}
          className={`${CONTROL} ${f.wide ? 'w-[13rem]' : 'w-[7.75rem]'}`}
          value={values[f.key] ?? ''}
          onChange={(e) => set(f.key, e.target.value)}
        >
          <option value="">{f.emptyLabel ?? `All ${plural(f.label)}`}</option>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {/* An item's code, design and colour on the line under its name, and
            searched with it: three "Cotton Twill" items are told apart here. */}
          {(options[f.optionsFrom ?? ''] ?? []).map((o) => (
            <option key={o.id} value={o.id} data-sub={o.sub || undefined}>
              {o.name}
            </option>
          ))}
        </SmartSelect>
      )
    }

    // A date on its own ("As on", "Approved On") says what it is: a bare date box beside the period read as a
    // second "to" date (14 Dec 2026).
    if (f.type === 'date') {
      return (
        <label key={f.key} className="flex shrink-0 items-center gap-1.5">
          <span className="text-muted-foreground text-xs whitespace-nowrap">{f.label}</span>
          <input
            type="date"
            title={f.help}
            aria-label={f.label}
            className={`${CONTROL} w-[8rem]`}
            value={values[f.key] ?? ''}
            onChange={(e) => set(f.key, e.target.value)}
          />
        </label>
      )
    }

    return (
      <input
        key={f.key}
        type="text"
        title={f.help}
        aria-label={f.label}
        className={`${CONTROL} w-[9rem]`}
        // Its own name ("Design No.", "Colour", "Stage"); "Search…" only for the search box (15 Dec 2026: every
        // text box read "Search…" and three on one bar could not be told apart). The help is the tooltip.
        placeholder={f.label === 'Search' ? 'Search…' : `${f.label}…`}
        value={values[f.key] ?? ''}
        onChange={(e) => set(f.key, e.target.value)}
      />
    )
  }

  return (
    <div className="border-border bg-card rounded-xl border">
      <div className="flex items-center gap-1.5 overflow-x-auto px-2 py-1.5">

        {dated && (
          <>
            <SmartSelect
              aria-label="Period"
              className={`${CONTROL} w-[7.5rem]`}
              value={activePreset}
              onChange={(e) => {
                const p = presets().find((x) => x.label === e.target.value)
                // "Custom" clears the dates rather than inventing a range —
                // the two boxes beside it are where a custom one is typed.
                onChange(
                  p
                    ? { ...values, from: ymd(p.from), to: ymd(p.to) }
                    : { ...values, from: '', to: '' }
                )
              }}
            >
              <option value="">Custom period</option>
              {presets().map((p) => (
                <option key={p.label} value={p.label}>
                  {p.label}
                </option>
              ))}
            </SmartSelect>
            <input
              type="date"
              aria-label="From"
              title="From"
              className={`${CONTROL} w-[8rem]`}
              value={values.from ?? ''}
              onChange={(e) => set('from', e.target.value)}
            />
            <span className="text-muted-foreground shrink-0 text-xs">to</span>
            <input
              type="date"
              aria-label="To"
              title="To"
              className={`${CONTROL} w-[8rem]`}
              value={values.to ?? ''}
              onChange={(e) => set('to', e.target.value)}
            />
          </>
        )}

        {rest.map(field)}

        <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
          {missing.length > 0 && (
            <span className="text-xs text-red-400">
              {missing.join(' and ')} {missing.length === 1 ? 'is' : 'are'} required
            </span>
          )}
          {anySet && (
            <button
              type="button"
              onClick={() => clear(filters.map((f) => f.key))}
              title="Clear every filter"
              className="text-muted-foreground hover:text-foreground flex h-8 items-center gap-1.5 px-1 text-xs transition-colors"
            >
              <RotateCcw size={13} />
            </button>
          )}
          <button
            className={`btn-primary h-8 px-3 text-xs whitespace-nowrap ${dirty ? '' : 'opacity-90'}`}
            onClick={onRun}
            disabled={loading || missing.length > 0}
            title={dirty ? 'The filters changed since this ran: run it again' : undefined}
          >
            <Play size={13} />
            {dirty ? 'Run' : 'Re-run'}
          </button>
        </div>
      </div>

    </div>
  )
}
