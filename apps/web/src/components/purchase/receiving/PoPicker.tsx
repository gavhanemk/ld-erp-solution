'use client'

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'

/** A PO as the picker lists it: its number and date, and what is still due on it. */
export interface PoOption {
  id: string
  poNumber: string
  poDate?: string | null
  /** "Poplin White — 40 mtr", one per item still due. */
  due: string[]
}

/** Items shown under a PO before "+ N more". */
const DUE_SHOWN = 2
/** The list's width at most (26rem), and the gap it keeps from the screen's edges. */
const LIST_WIDTH = 416
const EDGE = 16

/*
 * Book GRN's PO No (owner, 14 Dec 2026): a box like the others in the row that
 * is also the search. Each ticked PO sits in it as a tag with × to take it out;
 * typing filters the list under it (by PO number or an item still due) and
 * ticks are made there, several at once.
 *
 * Keys: ↑ ↓ move through the list, Enter ticks the PO lit up (the first match
 * while typing), Space ticks it once the arrows have been used (before that it
 * types a space, for item names), Backspace in the empty box takes out the last
 * PO, Esc closes the list. The list keeps one order (newest first) while
 * ticking, so nothing jumps under the pointer.
 */
export function PoPicker({
  id,
  disabled,
  placeholder,
  options,
  query,
  onQuery,
  ticked,
  onToggle,
  allTicked,
  someTicked,
  onToggleAll,
  onClear,
}: {
  /** The box's id: its label points at it. */
  id: string
  disabled: boolean
  placeholder: string
  /** The POs matching what is typed (the caller filters, so Select all ticks exactly these). */
  options: PoOption[]
  query: string
  onQuery: (q: string) => void
  /** The ticked POs, by number, shown as tags in the box. */
  ticked: Array<{ id: string; poNumber: string }>
  onToggle: (poId: string) => void
  allTicked: boolean
  someTicked: boolean
  onToggleAll: () => void
  onClear: () => void
}) {
  const [open, setOpen] = useState(false)
  /** The PO lit up for the keys, by its place in the list; -1 is none. */
  const [active, setActive] = useState(-1)
  /** The arrows were used since the last letter typed: Space then ticks instead of typing. */
  const [byArrows, setByArrows] = useState(false)
  /*
   * Where the list opens: as wide as it can be up to 26rem, not as narrow as the
   * box (a phone puts PO No in a half-width column), and moved left as far as it
   * must to stay on the screen.
   */
  const [place, setPlace] = useState({ width: LIST_WIDTH, left: 0 })
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  // Escape closes the list only, never the window it sits in.
  useEscape(() => setOpen(false), open)

  // The PO lit up stays in view as the arrows move.
  useEffect(() => {
    if (open && active >= 0) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])
  // A list that shrank under the typing keeps the light on a PO that is there.
  useEffect(() => {
    if (active >= options.length) setActive(options.length - 1)
  }, [options.length, active])

  const show = () => {
    if (open || disabled) return
    const left = box.current?.getBoundingClientRect().left ?? 0
    const width = Math.min(LIST_WIDTH, window.innerWidth - 2 * EDGE)
    setPlace({ width, left: Math.min(0, window.innerWidth - EDGE - (left + width)) })
    setOpen(true)
  }

  const tickLit = () => {
    const at = active >= 0 ? active : 0
    const o = options[at]
    if (!o) return
    onToggle(o.id)
    // Typed to find one PO: the box clears for the next.
    if (query) {
      onQuery('')
      setActive(0)
    }
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      show()
      setByArrows(true)
      setActive((a) => (e.key === 'ArrowDown' ? Math.min(a + 1, options.length - 1) : Math.max(a - 1, 0)))
    } else if (e.key === 'Enter' && open) {
      // Ticks; with the list closed, Enter goes on to the next box as everywhere else.
      e.preventDefault()
      tickLit()
    } else if (e.key === ' ' && open && byArrows && active >= 0) {
      e.preventDefault()
      tickLit()
    } else if (e.key === 'Backspace' && query === '' && ticked.length) {
      e.preventDefault()
      onToggle(ticked[ticked.length - 1].id)
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div ref={box} className="relative">
      {/* The box: the ticked POs as tags, then the typing. Pressing anywhere in it opens the list. */}
      <div
        className={cn(
          'form-input flex min-h-9 w-full flex-wrap items-center gap-1 py-1 pr-8',
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-text',
        )}
        onMouseDown={(e) => {
          if (disabled || e.target === input.current) return
          e.preventDefault()
          input.current?.focus()
          if (open) setOpen(false)
          else show()
        }}
      >
        {ticked.map((t) => (
          <span key={t.id} data-po-chip={t.id} className="bg-primary/10 text-primary inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium">
            {t.poNumber}
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Remove ${t.poNumber}`}
              title={`Remove ${t.poNumber}`}
              className="hover:text-foreground -mr-0.5 rounded"
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onToggle(t.id)
              }}
            >
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={id}
          type="text"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-autocomplete="list"
          autoComplete="off"
          disabled={disabled}
          value={query}
          onChange={(e) => {
            onQuery(e.target.value)
            setByArrows(false)
            setActive(0)
            show()
          }}
          onClick={show}
          onKeyDown={onKey}
          placeholder={ticked.length ? 'Type to add…' : placeholder}
          className="text-foreground placeholder:text-muted-foreground min-w-[6rem] flex-1 bg-transparent text-sm focus:outline-none disabled:cursor-not-allowed"
        />
        <ChevronDown size={14} className="text-muted-foreground pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
      </div>

      {open && (
        <div data-po-list className="bg-popover border-border absolute top-full z-30 mt-1 rounded-lg border shadow-lg" style={{ width: place.width, left: place.left }}>
          {options.length > 0 && (
            <label className="border-border hover:bg-secondary flex cursor-pointer items-center gap-2 border-b px-3 py-2 text-xs font-medium">
              <input
                type="checkbox"
                data-po-all
                tabIndex={-1}
                checked={allTicked}
                ref={(el) => {
                  if (el) el.indeterminate = someTicked && !allTicked
                }}
                onChange={onToggleAll}
              />
              Select all{query.trim() ? ' shown' : ''} ({options.length})
            </label>
          )}

          <ul ref={listRef} role="listbox" aria-multiselectable="true" aria-label="Purchase orders" className="max-h-72 overflow-y-auto p-1">
            {options.map((o, i) => {
              const on = ticked.some((t) => t.id === o.id)
              return (
                <li key={o.id} role="option" aria-selected={on} data-index={i} onMouseEnter={() => setActive(i)}>
                  <label className={cn('flex cursor-pointer items-start gap-2 rounded px-2 py-1.5', i === active && 'bg-secondary')}>
                    <input type="checkbox" data-po={o.id} tabIndex={-1} checked={on} onChange={() => onToggle(o.id)} className="mt-0.5" aria-label={`Tick ${o.poNumber}`} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="text-foreground whitespace-nowrap font-mono text-xs font-medium">{o.poNumber}</span>
                        <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                          {o.poDate ? new Date(o.poDate).toLocaleDateString('en-GB') : ''}
                        </span>
                      </span>
                      <span className="text-muted-foreground block truncate text-[11px]" title={o.due.join('\n') || undefined}>
                        {o.due.length ? o.due.slice(0, DUE_SHOWN).join(' · ') + (o.due.length > DUE_SHOWN ? ` · + ${o.due.length - DUE_SHOWN} more` : '') : 'Nothing due'}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
            {options.length === 0 && (
              <li className="text-muted-foreground px-2 py-3 text-center text-xs">{query.trim() ? `No PO or item matches "${query.trim()}".` : 'No PO of this supplier is waiting for goods.'}</li>
            )}
          </ul>

          <div className="border-border flex items-center justify-between gap-2 border-t px-3 py-1.5">
            <span className="text-muted-foreground text-[11px]">
              {ticked.length} ticked · <span className="hidden sm:inline">↑ ↓ move · Enter ticks · </span>Esc closes
            </span>
            <div className="flex items-center gap-3">
              {ticked.length > 0 && (
                <button type="button" className="text-muted-foreground hover:text-foreground text-[11px] font-medium" onClick={onClear}>
                  Clear
                </button>
              )}
              <button type="button" className="text-primary text-[11px] font-semibold" onClick={() => setOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
