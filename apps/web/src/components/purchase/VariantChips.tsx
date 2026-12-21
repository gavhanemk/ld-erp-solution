'use client'

import { useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, Loader2, Plus, X } from 'lucide-react'
import { can } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { NewValueBox } from '@/components/masters/VariantMatrix'
import type { Parameter, Value } from '@/components/masters/variantCombos'
import { usedParameters, type GroupInfo } from './VariantGroupPicker'

const inr = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })

/** How many picked values the field shows by name before "+N more". */
const SHOWN = 2

/** A colour's dot: its own colour when the name is one (RED, navy, teal), else a plain ring. */
export function Dot({ name }: { name: string }) {
  const n = name.trim().toLowerCase()
  const real = typeof CSS !== 'undefined' && CSS.supports?.('color', n) ? n : null
  return (
    <span
      aria-hidden
      className="border-border inline-block h-2.5 w-2.5 shrink-0 rounded-full border"
      style={real ? { backgroundColor: real } : undefined}
    />
  )
}

/** What one parameter offers: the values this item is made in (switched on), then anything ticked besides. */
export function madeValues(parameter: Parameter, info: GroupInfo, picked: string[] = []): Value[] {
  const made: Value[] = []
  for (const v of info.variants) {
    const val = v.values[parameter.id]
    if (v.isActive && val && !made.some((m) => m.id === val.id)) made.push({ id: val.id, name: val.name, code: val.code ?? '' })
  }
  for (const id of picked) {
    if (made.some((m) => m.id === id)) continue
    const val = parameter.values.find((x) => x.id === id) ?? info.variants.map((v) => v.values[parameter.id]).find((x) => x?.id === id)
    if (val) made.push({ id: val.id, name: val.name, code: val.code ?? '' })
  }
  return made
}

/**
 * A fabric's colours (and sizes) on its order / enquiry line: one compact
 * dropdown field per parameter (8 Dec 2026, the owner: "a dropdown field next
 * to the item name; the chips look messy"), on the line under the item code
 * and name. Typing in the field narrows its list at once; the list shows each
 * colour with the last rate paid, then the master's colours this item is not
 * made in yet; "+ New colour" at its foot adds one to Masters → Parameters.
 *
 * `layout="grid"` puts the fields in the row's four-column picker grid (the
 * order and enquiry tables); `"stack"` one under the other (a phone card).
 */
export function VariantChips({
  info,
  picked,
  onChange,
  onValueAdded,
  rateOf,
  busy,
  problem,
  layout = 'grid',
  summary,
}: {
  info: GroupInfo | undefined
  picked: Record<string, string[]>
  onChange: (next: Record<string, string[]>) => void
  onValueAdded: (parameterId: string, v: Value) => void
  /** The last rate paid for a value: a number, null when never ordered, undefined while loading. */
  rateOf: (parameterId: string, valueId: string) => number | null | undefined
  busy: boolean
  problem: string | null
  layout?: 'grid' | 'stack'
  /** A line under the picker, in its own place: what is picked ("2 of 10 colours picked"). */
  summary?: string
}) {
  if (!info) {
    if (problem) return <p className="warn-text mt-1.5 text-xs">{problem}</p>
    return (
      <p className="text-muted-foreground mt-1.5 flex items-center gap-1.5 text-xs">
        <Loader2 size={12} className="animate-spin" /> Loading its colours and sizes…
      </p>
    )
  }
  const params = usedParameters(info)
  const waiting =
    params.length > 1 && params.some((p) => (picked[p.id] ?? []).length) && params.find((p) => !(picked[p.id] ?? []).length)
  // In the picker grid: one field under the code and the name; two — colours, then sizes under the name.
  const place = (k: number) =>
    layout === 'stack' ? '' : params.length === 1 ? 'col-start-3 col-span-2' : k === 0 ? 'col-start-2 col-span-2' : 'col-start-4'
  return (
    <div className="mt-1.5" data-grid-skip>
      <div className={layout === 'stack' ? 'space-y-1.5' : 'grid grid-cols-[1fr_1fr_1fr_1.5fr] gap-1.5 [&>*]:min-w-0'}>
        {params.slice(0, layout === 'stack' ? params.length : 2).map((p, k) => (
          <div key={p.id} className={place(k)}>
            <ValueSelect
              parameter={p}
              info={info}
              picked={picked[p.id] ?? []}
              onToggle={(id) => {
                const now = picked[p.id] ?? []
                onChange({ ...picked, [p.id]: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] })
              }}
              onValueAdded={(v) => onValueAdded(p.id, v)}
              rateOf={(id) => rateOf(p.id, id)}
              busy={busy}
            />
          </div>
        ))}
      </div>
      {/* What is picked, under the picker it is about (21 Dec 2026): "2 of 10 colours picked". */}
      {summary && (
        <div className={layout === 'stack' ? '' : 'grid grid-cols-[1fr_1fr_1fr_1.5fr] gap-1.5'}>
          <p className={`text-muted-foreground mt-1 text-xs ${layout === 'stack' ? '' : params.length === 1 ? 'col-start-3 col-span-2' : 'col-start-2 col-span-3'}`}>{summary}</p>
        </div>
      )}
      {busy && (
        <p className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
          <Loader2 size={12} className="animate-spin" /> Adding it to the item…
        </p>
      )}
      {waiting && (
        <p className="text-muted-foreground mt-1 text-xs">
          Pick its {waiting.name.toLowerCase()} too: each colour line is one {params.map((p) => p.name.toLowerCase()).join(' and ')}.
        </p>
      )}
      {problem && <p className="warn-text mt-1 text-xs">{problem}</p>}
    </div>
  )
}

function ValueSelect({
  parameter,
  info,
  picked,
  onToggle,
  onValueAdded,
  rateOf,
  busy,
}: {
  parameter: Parameter
  info: GroupInfo
  picked: string[]
  onToggle: (id: string) => void
  onValueAdded: (v: Value) => void
  rateOf: (valueId: string) => number | null | undefined
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hi, setHi] = useState(0)
  const [creating, setCreating] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // Escape with the list open closes the list only, never the form.
  useEscape(() => setOpen(false), open)
  const word = parameter.name.toLowerCase()
  // A colour dot only where the values are colours, never on sizes.
  const isColour = /colou?r/i.test(parameter.name)
  const mayAdd = can('masters', 'create')

  const made = madeValues(parameter, info, picked)
  const others = parameter.values.filter((v) => !made.some((m) => m.id === v.id))
  const nameOf = (id: string) => made.find((m) => m.id === id)?.name ?? parameter.values.find((v) => v.id === id)?.name ?? id
  const q = query.trim().toLowerCase()
  const fits = (v: Value) => !q || v.name.toLowerCase().includes(q) || v.code.toLowerCase().includes(q)
  const options = [...made.filter(fits).map((v) => ({ v, made: true })), ...others.filter(fits).map((v) => ({ v, made: false }))]
  const exact = options.some((o) => o.v.name.toLowerCase() === q)
  const at = Math.min(hi, Math.max(0, options.length - 1))

  const toggle = (id: string) => {
    onToggle(id)
    setQuery('')
    setHi(0)
    input.current?.focus()
  }
  const startNew = () => {
    setCreating(query.trim())
    setQuery('')
    setOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div
          ref={box}
          onClick={() => {
            if (busy) return
            input.current?.focus()
            setOpen(true)
          }}
          className={`form-input relative flex h-9 flex-nowrap items-center gap-1 overflow-hidden px-2 pr-7 text-xs ${busy ? 'opacity-70' : 'cursor-text'}`}
        >
          <span className="text-muted-foreground shrink-0 font-medium">{parameter.name}s</span>
          {picked.slice(0, SHOWN).map((id) => (
            <span key={id} className="border-primary/40 bg-primary/10 text-foreground inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px font-semibold">
              {isColour && <Dot name={nameOf(id)} />}
              {nameOf(id)}
              <button
                type="button"
                aria-label={`Remove ${nameOf(id)}`}
                disabled={busy}
                className="text-muted-foreground hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation()
                  onToggle(id)
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {picked.length > SHOWN && <span className="text-muted-foreground shrink-0 whitespace-nowrap">+{picked.length - SHOWN} more</span>}
          <input
            ref={input}
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            aria-label={`${parameter.name}s`}
            disabled={busy}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setHi(0)
              setOpen(true)
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setOpen(true)
                setHi((h) => {
                  const n = options.length
                  if (!n) return 0
                  return e.key === 'ArrowDown' ? (Math.min(h, n - 1) + 1) % n : (Math.min(h, n - 1) - 1 + n) % n
                })
              } else if (e.key === 'Enter') {
                // The list's own: tick the highlighted one, or add what was typed.
                e.preventDefault()
                e.stopPropagation()
                if (open && options.length) toggle(options[at].v.id)
                else if (q && mayAdd) startNew()
              } else if (e.key === 'Backspace' && !query && picked.length) {
                onToggle(picked[picked.length - 1])
              } else if (e.key === 'Escape' && open) {
                e.stopPropagation()
                setOpen(false)
              }
            }}
            placeholder={picked.length ? '' : `Pick ${word}s…`}
            className="text-foreground placeholder:text-muted-foreground min-w-[1.5rem] flex-1 bg-transparent text-xs focus:outline-none"
          />
          <ChevronDown size={14} className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
        </div>
      </Popover.Anchor>

      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (box.current?.contains(e.target as Node)) e.preventDefault()
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="bg-popover border-border z-[1000] flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-[18rem] flex-col overflow-hidden rounded-lg border shadow-xl"
        >
          <div className="text-muted-foreground border-border border-b px-2.5 py-1.5 text-[11px]">
            {made.length} {word}s on this item · type to search
          </div>
          <ul role="listbox" aria-multiselectable="true" aria-label={`${parameter.name}s`} className="min-h-0 flex-1 overflow-y-auto p-1">
            {options.map((o, k) => {
              const on = picked.includes(o.v.id)
              const rate = o.made ? rateOf(o.v.id) : undefined
              return (
                <li key={o.v.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHi(k)}
                    onClick={() => toggle(o.v.id)}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${k === at ? 'bg-secondary' : ''}`}
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                      {on && <Check size={11} />}
                    </span>
                    {isColour && <Dot name={o.v.name} />}
                    <span className="text-foreground min-w-0 flex-1 truncate font-medium">{o.v.name}</span>
                    <span className="text-muted-foreground whitespace-nowrap text-xs">
                      {!o.made ? 'not made yet' : typeof rate === 'number' ? `last ₹${inr(rate)}` : rate === null ? 'never ordered' : ''}
                    </span>
                  </button>
                </li>
              )
            })}
            {options.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center text-xs">No {word} matches “{query}”.</li>}
          </ul>
          <div className="border-border flex items-center justify-between gap-2 border-t px-2.5 py-1.5">
            <span className="text-muted-foreground text-[11px]">{picked.length} picked</span>
            {mayAdd && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={startNew}
                className="text-primary flex items-center gap-1 text-xs font-medium hover:underline"
              >
                <Plus size={12} /> New {word}
                {query.trim() && !exact ? ` “${query.trim()}”` : ''}
              </button>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>

      {creating !== null && (
        <div className="mt-2">
          <NewValueBox
            parameter={parameter}
            initialName={creating}
            onAdded={(v) => {
              onValueAdded(v)
              setCreating(null)
            }}
            onCancel={() => setCreating(null)}
            note="Added to Masters → Parameters and to this item, then ticked here."
          />
        </div>
      )}
    </Popover.Root>
  )
}
