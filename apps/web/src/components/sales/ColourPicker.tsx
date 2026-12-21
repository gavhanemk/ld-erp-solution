'use client'

import { useMemo, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, Search } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import { Dot } from '@/components/purchase/VariantChips'

export interface ColourChoice {
  /** The colour's own item (a variant of the garment). */
  id: string
  colour: string
  code: string
}

/**
 * The colours of a garment on a sales order line (9 Dec 2026, the owner: the
 * garment is one item; pick its colours here, all or two or three as the
 * order needs). A box like the others in the row; its list searches as you
 * type, ticks several, and has "Select all" at the top.
 */
export function ColourPicker({
  choices,
  picked,
  onChange,
  className = '',
  label,
  allLabel,
}: {
  choices: ColourChoice[]
  picked: string[]
  onChange: (ids: string[]) => void
  className?: string
  /** For screen readers: "Row 1 colours". */
  label: string
  /** Shown on the box when every colour is ticked ("All colours"), in place of the names. */
  allLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Escape closes the list only, never the order it sits in.
  useEscape(() => setOpen(false), open)

  const shown = useMemo(() => {
    const t = query.trim().toLowerCase()
    return t ? choices.filter((c) => c.colour.toLowerCase().includes(t) || c.code.toLowerCase().includes(t)) : choices
  }, [choices, query])
  const names = choices.filter((c) => picked.includes(c.id)).map((c) => c.colour)
  const all = choices.length > 0 && choices.every((c) => picked.includes(c.id))
  const toggle = (id: string) => onChange(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setQuery('')
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${names.join(', ') || 'none picked'}`}
          title={names.join(', ') || undefined}
          className={`${className} relative flex items-center pr-7 text-left ${names.length ? 'text-foreground' : 'text-muted-foreground'}`}
          data-colour-picker
        >
          <span className="truncate">
            {all && allLabel ? allLabel : names.length === 0 ? 'Pick colours' : names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`}
          </span>
          <ChevronDown size={13} className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="bg-popover border-border z-[1000] flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-[15rem] flex-col overflow-hidden rounded-lg border shadow-xl"
        >
          <div className="border-border flex items-center gap-2 border-b px-2.5 py-2">
            <Search size={13} className="text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type to search colours…"
              className="text-foreground placeholder:text-muted-foreground flex-1 bg-transparent text-xs focus:outline-none"
              aria-label={`Search ${label}`}
            />
          </div>
          <ul role="listbox" aria-multiselectable="true" aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1">
            {!query.trim() && choices.length > 1 && (
              <li role="option" aria-selected={all}>
                <button
                  type="button"
                  onClick={() => onChange(all ? [] : choices.map((c) => c.id))}
                  className="hover:bg-secondary border-border mb-1 flex w-full items-center gap-2 rounded border-b px-2 py-1.5 text-left text-xs font-semibold"
                >
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${all ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                    {all && <Check size={11} />}
                  </span>
                  Select all
                  <span className="text-muted-foreground ml-auto font-normal tabular-nums">{choices.length}</span>
                </button>
              </li>
            )}
            {shown.map((c) => {
              const on = picked.includes(c.id)
              return (
                <li key={c.id} role="option" aria-selected={on}>
                  <button type="button" onClick={() => toggle(c.id)} className="hover:bg-secondary flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs" data-colour={c.colour}>
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                      {on && <Check size={11} />}
                    </span>
                    <Dot name={c.colour} />
                    <span className="text-foreground min-w-0 flex-1 truncate">{c.colour}</span>
                    <span className="text-muted-foreground font-mono text-[10px]">{c.code}</span>
                  </button>
                </li>
              )
            })}
            {shown.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center text-xs">{choices.length ? 'No colour matches' : 'This item has no colours'}</li>}
          </ul>
          <div className="border-border text-muted-foreground border-t px-2.5 py-1.5 text-[11px]">
            {picked.length} of {choices.length} picked
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
