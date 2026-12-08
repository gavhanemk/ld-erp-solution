'use client'

import { useState } from 'react'
import { Check, Loader2, Plus, Search, X } from 'lucide-react'
import { can } from '@/lib/api'
import { NewValueBox } from '@/components/masters/VariantMatrix'
import type { Parameter, Value } from '@/components/masters/variantCombos'
import { usedParameters, type GroupInfo } from './VariantGroupPicker'

/** Past this many colours a chip row gets a search box (a fabric can be made in fifty). */
const SEARCH_FROM = 12

const inr = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })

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

/**
 * A fabric's colours (and sizes) as chips on its order / enquiry line (8 Dec
 * 2026, the owner's "structured" image): picked ones filled with a ✓, the
 * colours this fabric is made in dashed ("+ BLACK last ₹122"), a search box
 * once there are many, and "+ New colour" at the end — which finds a colour in
 * Masters → Parameters the fabric is not made in yet, or adds a new one.
 */
export function VariantChips({
  info,
  picked,
  onChange,
  onValueAdded,
  rateOf,
  busy,
  problem,
}: {
  info: GroupInfo | undefined
  picked: Record<string, string[]>
  onChange: (next: Record<string, string[]>) => void
  onValueAdded: (parameterId: string, v: Value) => void
  /** The last rate paid for a value: a number, null when never ordered, undefined while loading. */
  rateOf: (parameterId: string, valueId: string) => number | null | undefined
  busy: boolean
  problem: string | null
}) {
  if (!info) {
    if (problem) return <p className="warn-text mt-2 text-[11px]">{problem}</p>
    return (
      <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-[11px]">
        <Loader2 size={12} className="animate-spin" /> Loading its colours and sizes…
      </p>
    )
  }
  const params = usedParameters(info)
  const waiting =
    params.length > 1 && params.some((p) => (picked[p.id] ?? []).length) && params.find((p) => !(picked[p.id] ?? []).length)
  return (
    <div className="mt-2 space-y-1.5" data-grid-skip>
      {params.map((p) => (
        <ChipRow
          key={p.id}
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
      ))}
      {busy && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
          <Loader2 size={12} className="animate-spin" /> Adding it to the item…
        </p>
      )}
      {waiting && (
        <p className="text-muted-foreground text-[11px]">
          Pick its {waiting.name.toLowerCase()} too: each colour line is one {params.map((p) => p.name.toLowerCase()).join(' and ')}.
        </p>
      )}
      {problem && <p className="warn-text text-[11px]">{problem}</p>}
    </div>
  )
}

/** What one parameter's chips are made of: the values this item is made in, then anything ticked besides. */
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

function ChipRow({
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
  const [query, setQuery] = useState('')
  const [finding, setFinding] = useState(false)
  const [find, setFind] = useState('')
  const [creating, setCreating] = useState<string | null>(null)
  const word = parameter.name.toLowerCase()
  const made = madeValues(parameter, info, picked)
  const q = query.trim().toLowerCase()
  const shown = made.length > SEARCH_FROM && q ? made.filter((v) => picked.includes(v.id) || v.name.toLowerCase().includes(q) || v.code.toLowerCase().includes(q)) : made
  const f = find.trim().toLowerCase()
  const others = parameter.values.filter((v) => !made.some((m) => m.id === v.id) && (!f || v.name.toLowerCase().includes(f) || v.code.toLowerCase().includes(f)))
  const mayAdd = can('masters', 'create')

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${parameter.name}s`}>
        <span className="text-foreground mr-1 text-xs font-semibold">{parameter.name}s</span>
        {shown.map((v) => {
          const on = picked.includes(v.id)
          const rate = on ? undefined : rateOf(v.id)
          return (
            <button
              key={v.id}
              type="button"
              disabled={busy}
              aria-pressed={on}
              aria-label={`${on ? 'Remove' : 'Add'} ${v.name}`}
              onClick={() => onToggle(v.id)}
              className={
                on
                  ? 'border-primary/50 bg-primary/10 text-foreground inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold'
                  : 'border-border text-foreground hover:border-primary/60 inline-flex h-7 items-center gap-1.5 rounded-md border border-dashed px-2.5 text-xs'
              }
            >
              <Dot name={v.name} />
              {on ? (
                <>
                  {v.name}
                  <Check size={13} className="text-primary" />
                </>
              ) : (
                <>
                  + {v.name}
                  {typeof rate === 'number' && <span className="text-muted-foreground text-[11px]">last ₹{inr(rate)}</span>}
                </>
              )}
            </button>
          )
        })}
        {made.length > SEARCH_FROM && (
          <span className="border-border inline-flex h-7 items-center gap-1.5 rounded-md border px-2">
            <Search size={12} className="text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${made.length} ${word}s`}
              aria-label={`Search ${word}s`}
              className="text-foreground placeholder:text-muted-foreground w-32 bg-transparent text-xs focus:outline-none"
            />
          </span>
        )}
        {mayAdd && !finding && creating === null && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setFinding(true)}
            className="text-primary border-primary/40 hover:bg-primary/10 inline-flex h-7 items-center gap-1 rounded-md border border-dashed px-2.5 text-xs font-medium"
          >
            <Plus size={12} /> New {word}
          </button>
        )}
        {shown.length === 0 && q && <span className="text-muted-foreground text-[11px]">No {word} matches “{query}”.</span>}
      </div>

      {finding && (
        <div className="border-border bg-card mt-1.5 rounded-lg border p-2" role="group" aria-label={`Add a ${word}`}>
          <div className="flex items-center gap-2">
            <Search size={13} className="text-muted-foreground" />
            <input
              autoFocus
              value={find}
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setFinding(false)
                }
              }}
              placeholder={`Find a ${word} in Masters → Parameters…`}
              aria-label={`Find a ${word}`}
              className="text-foreground placeholder:text-muted-foreground flex-1 bg-transparent text-xs focus:outline-none"
            />
            <button type="button" aria-label="Close" className="text-muted-foreground hover:text-foreground" onClick={() => setFinding(false)}>
              <X size={13} />
            </button>
          </div>
          <div className="mt-1.5 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
            {others.slice(0, 40).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setFinding(false)
                  setFind('')
                  onToggle(v.id)
                }}
                className="border-border hover:border-primary/50 inline-flex h-7 items-center gap-1.5 rounded-md border border-dashed px-2.5 text-xs"
              >
                <Dot name={v.name} /> + {v.name} <span className="text-muted-foreground text-[10px]">not made yet</span>
              </button>
            ))}
            {others.length === 0 && <span className="text-muted-foreground text-[11px]">Nothing else in the master matches.</span>}
          </div>
          <button
            type="button"
            className="text-primary mt-1.5 inline-flex items-center gap-1 text-xs font-medium hover:underline"
            onClick={() => {
              setCreating(find.trim())
              setFinding(false)
            }}
          >
            <Plus size={12} /> Create a new {word}
            {find.trim() ? ` “${find.trim()}”` : ''}
          </button>
        </div>
      )}

      {creating !== null && (
        <div className="mt-2">
          <NewValueBox
            parameter={parameter}
            initialName={creating}
            onAdded={(v) => {
              onValueAdded(v)
              setCreating(null)
              setFind('')
            }}
            onCancel={() => setCreating(null)}
            note="Added to Masters → Parameters and to this item, then ticked here."
          />
        </div>
      )}
    </div>
  )
}
