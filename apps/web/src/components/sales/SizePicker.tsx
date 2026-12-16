'use client'

import { useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import type { SizeOption } from './SizeQtyGrid'

const hasPieces = (values: Array<Record<string, string>>, id: string) => values.some((v) => (Number(v[id]) || 0) > 0)

/** 2XL (or XXL), however it is spelt: the run's own order past it is sizes most lines never need. */
const PAST_2XL = /^(2xl|xxl)$/i

/**
 * A fresh line's sizes, before anything is typed: up to 2XL ticked, bigger
 * sizes off until picked by hand (16 Dec 2026, the owner — most lines never
 * use 3XL and up, and a run of ten sizes opened ten wide boxes nobody
 * wanted). A run with no 2XL in it (sizes by waist, age, and so on) has no
 * such cut-off, so it still opens with everything shown.
 */
const defaultHidden = (run: SizeOption[]): string[] => {
  const cutoff = run.findIndex((s) => PAST_2XL.test(s.code.trim()))
  return cutoff < 0 ? [] : run.slice(cutoff + 1).map((s) => s.id)
}

/**
 * Which of a size run's sizes a line shows (15 Dec 2026, the owner: choose
 * the sizes needed, and the boxes fit the sizes chosen). A new line shows up
 * to 2XL; a saved one opens at the sizes it has pieces in. A size holding
 * pieces always shows, so nothing typed is ever hidden. A different run starts
 * afresh.
 */
export function useSizeChoice(run: SizeOption[] | null, values: Array<Record<string, string>>) {
  const runKey = run?.map((s) => s.id).join(',') ?? ''
  const startHidden = () => {
    if (!run) return []
    if (!run.some((s) => hasPieces(values, s.id))) return defaultHidden(run)
    return run.filter((s) => !hasPieces(values, s.id)).map((s) => s.id)
  }
  const [choice, setChoice] = useState(() => ({ runKey, hidden: startHidden() }))
  // Another size run on the line: its sizes as a line of it starts.
  if (choice.runKey !== runKey) setChoice({ runKey, hidden: startHidden() })
  const hidden = choice.runKey === runKey ? choice.hidden : []
  const locked = run ? run.filter((s) => hasPieces(values, s.id)).map((s) => s.id) : []
  const shown = run ? run.filter((s) => !hidden.includes(s.id) || locked.includes(s.id)) : null
  return {
    shown,
    shownIds: shown?.map((s) => s.id) ?? [],
    locked,
    setShown: (ids: string[]) => setChoice({ runKey, hidden: (run ?? []).filter((s) => !ids.includes(s.id)).map((s) => s.id) }),
  }
}

/**
 * The sizes a line shows, picked from its size run: a small box at the start
 * of the size boxes, "Sizes 6 of 10". A size with pieces in it stays ticked
 * (empty it first); at least one size always shows.
 */
export function SizePicker({
  run,
  shown,
  locked,
  onChange,
  label,
}: {
  run: SizeOption[]
  shown: string[]
  /** Sizes with pieces in them: they cannot be hidden. */
  locked: string[]
  onChange: (ids: string[]) => void
  /** For screen readers: "Row 1 sizes". */
  label: string
}) {
  const [open, setOpen] = useState(false)
  // Escape closes the list only, never the form it sits in.
  useEscape(() => setOpen(false), open)
  const all = shown.length === run.length
  const toggle = (id: string) => {
    if (shown.includes(id)) {
      if (locked.includes(id) || shown.length === 1) return
      onChange(shown.filter((x) => x !== id))
    } else onChange(run.filter((s) => s.id === id || shown.includes(s.id)).map((s) => s.id))
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="form-input text-foreground flex h-9 w-auto shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 text-xs"
          aria-label={`${label}: ${shown.length} of ${run.length} shown`}
          title="Choose the sizes this line needs"
          data-size-picker
        >
          <span className="text-muted-foreground">Sizes</span>
          <span className="font-semibold tabular-nums">{all ? 'All' : `${shown.length}/${run.length}`}</span>
          <ChevronDown size={13} className="text-muted-foreground" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="bg-popover border-border z-[1000] flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-56 flex-col overflow-hidden rounded-lg border shadow-xl"
        >
          <ul role="listbox" aria-multiselectable="true" aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1">
            <li role="option" aria-selected={all}>
              <button
                type="button"
                onClick={() => onChange(all ? run.filter((s) => locked.includes(s.id)).map((s) => s.id).concat(locked.length ? [] : [run[0].id]) : run.map((s) => s.id))}
                className="hover:bg-secondary border-border mb-1 flex w-full items-center gap-2 rounded border-b px-2 py-1.5 text-left text-xs font-semibold"
              >
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${all ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                  {all && <Check size={11} />}
                </span>
                All sizes
                <span className="text-muted-foreground ml-auto font-normal tabular-nums">{run.length}</span>
              </button>
            </li>
            {run.map((s) => {
              const on = shown.includes(s.id)
              const fixed = on && (locked.includes(s.id) || shown.length === 1)
              return (
                <li key={s.id} role="option" aria-selected={on}>
                  <button
                    type="button"
                    onClick={() => toggle(s.id)}
                    className={`hover:bg-secondary flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${fixed ? 'cursor-default' : ''}`}
                    title={locked.includes(s.id) ? 'It has pieces: empty its boxes to hide it' : s.label}
                    data-size={s.code}
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'} ${fixed ? 'opacity-60' : ''}`}>
                      {on && <Check size={11} />}
                    </span>
                    <span className="text-foreground min-w-0 flex-1 truncate font-medium">{s.code}</span>
                    {locked.includes(s.id) && <span className="text-muted-foreground text-[10px]">has pieces</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
