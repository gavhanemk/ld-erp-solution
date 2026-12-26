'use client'

import { useMemo, useState } from 'react'
import { Check, Loader2, Lock, Plus, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ColourPicker } from '@/components/sales/ColourPicker'
import type { CountItem } from './CountSheet'

/*
 * Choosing what to count (26 Dec 2026, the owner: "it's opening all items of that category, I don't need all"): the
 * items of the categories ticked, one line per item (BUTTON, not its fourteen stock codes); tick the ones you have,
 * and for an item in colours and sizes, only the colours and sizes you have — those, and only those, become rows.
 * Nothing is ticked for you. "Only items bought before" hides what was never purchased (rarely in stock).
 */

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }) : null)

/** One item to pick: an item with its colour and size variants, or an item with none. */
export interface PickItem {
  key: string
  name: string
  code: string
  category: string
  codes: CountItem[]
  colours: string[]
  sizes: string[]
  lastAt: string | null
  bought: boolean
  /** Stock codes of it already on the count sheet. */
  onSheet: number
  /** Stock codes of it already counted (in any store). */
  counted: number
}

export function groupItems(items: CountItem[], onSheet: Set<string>): PickItem[] {
  const by = new Map<string, PickItem>()
  for (const it of items) {
    const k = it.parent?.id ?? it.id
    const g =
      by.get(k) ??
      ({ key: k, name: it.parent?.name ?? it.name, code: it.parent?.code ?? it.code, category: it.category, codes: [], colours: [], sizes: [], lastAt: null, bought: false, onSheet: 0, counted: 0 } as PickItem)
    g.codes.push(it)
    if (it.colour && !g.colours.some((c) => key(c) === key(it.colour))) g.colours.push(it.colour)
    if (it.size && !g.sizes.some((z) => key(z) === key(it.size))) g.sizes.push(it.size)
    if (it.lastRate != null) g.bought = true
    if (it.lastAt && (!g.lastAt || it.lastAt > g.lastAt)) g.lastAt = it.lastAt
    if (onSheet.has(it.id)) g.onSheet += 1
    if (it.counted.length) g.counted += 1
    by.set(k, g)
  }
  for (const g of by.values()) g.sizes.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return [...by.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
}

interface Choice {
  colours: string[]
  sizes: string[]
}

export function CountPicker({
  items,
  loading,
  onSheet,
  onAdd,
}: {
  /** Every stock code of the categories ticked. */
  items: CountItem[]
  loading: boolean
  /** Stock codes already on the count sheet. */
  onSheet: Set<string>
  /** The stock codes picked, to come in as rows. */
  onAdd: (codes: CountItem[]) => void
}) {
  const [find, setFind] = useState('')
  const [boughtOnly, setBoughtOnly] = useState(true)
  const [picked, setPicked] = useState<Map<string, Choice>>(new Map())
  const groups = useMemo(() => groupItems(items, onSheet), [items, onSheet])
  const shown = groups.filter((g) => {
    if (boughtOnly && !g.bought && !picked.has(g.key)) return false
    const q = key(find)
    return !q || key(g.name).includes(q) || key(g.code).includes(q) || g.codes.some((c) => key(c.code).includes(q))
  })
  const hiddenNever = boughtOnly ? groups.filter((g) => !g.bought).length : 0

  /** The stock codes an item's choice makes: its colours × sizes picked (all of a dimension it does not have). */
  const codesOf = (g: PickItem, c: Choice) =>
    g.codes.filter(
      (it) => !onSheet.has(it.id) && (!g.colours.length || c.colours.some((x) => key(x) === key(it.colour))) && (!g.sizes.length || c.sizes.some((z) => key(z) === key(it.size))),
    )
  const total = [...picked.entries()].reduce((s, [k, c]) => {
    const g = groups.find((x) => x.key === k)
    return s + (g ? codesOf(g, c).length : 0)
  }, 0)
  const toggle = (g: PickItem) =>
    setPicked((m) => {
      const next = new Map(m)
      if (next.has(g.key)) next.delete(g.key)
      else next.set(g.key, { colours: [], sizes: [] })
      return next
    })
  const setChoice = (k: string, c: Partial<Choice>) => setPicked((m) => new Map(m).set(k, { ...(m.get(k) ?? { colours: [], sizes: [] }), ...c }))

  if (loading) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 py-3 text-sm">
        <Loader2 size={14} className="animate-spin" /> Reading the items…
      </p>
    )
  }
  if (!items.length) return null

  return (
    <div className="border-border space-y-2 rounded-lg border" data-count-picker>
      <div className="border-border flex flex-wrap items-center gap-3 border-b px-3 py-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={13} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input className="form-input h-8 pl-8 text-sm" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find among ${groups.length} items…`} aria-label="Find an item to pick" />
        </div>
        <label className="text-foreground flex items-center gap-1.5 text-xs" title="Items never bought are rarely in stock">
          <input type="checkbox" className="h-3.5 w-3.5" checked={boughtOnly} onChange={(e) => setBoughtOnly(e.target.checked)} data-bought-only />
          Only items bought before
          {hiddenNever > 0 && <span className="text-muted-foreground">({hiddenNever} never bought hidden)</span>}
        </label>
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {picked.size} {picked.size === 1 ? 'item' : 'items'} ticked · {total} {total === 1 ? 'row' : 'rows'}
        </span>
        <button
          type="button"
          className="btn-primary h-8 px-3 text-xs"
          disabled={!total}
          onClick={() => {
            const codes = [...picked.entries()].flatMap(([k, c]) => {
              const g = groups.find((x) => x.key === k)
              return g ? codesOf(g, c) : []
            })
            onAdd(codes)
            setPicked(new Map())
          }}
          data-add-picked
        >
          <Plus size={13} /> Add {total || ''} {total === 1 ? 'row' : 'rows'} to the count sheet
        </button>
      </div>
      <ul className="max-h-[22rem] divide-y divide-border/60 overflow-y-auto px-1 pb-1" aria-label="Items to count">
        {shown.length === 0 && <li className="text-muted-foreground px-3 py-4 text-center text-xs">{find.trim() ? `No item matches “${find.trim()}”.` : 'Nothing bought before here: untick “Only items bought before” to see every item.'}</li>}
        {shown.map((g) => {
          const on = picked.get(g.key)
          const rows = on ? codesOf(g, on).length : 0
          const all = g.onSheet === g.codes.length
          return (
            <li key={g.key} className={cn('px-2 py-2', on && 'bg-primary/5')} data-pick-item={g.code}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={!!on}
                  aria-label={`Count ${g.name}`}
                  disabled={all}
                  onClick={() => toggle(g)}
                  className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border', all && 'opacity-40')}
                >
                  {on && <Check size={11} />}
                </button>
                <button type="button" className="min-w-0 text-left" onClick={() => !all && toggle(g)} disabled={all}>
                  <span className="text-foreground text-sm font-medium">{g.name}</span> <span className="text-muted-foreground font-mono text-[11px]">{g.code}</span>
                </button>
                <span className="text-muted-foreground text-[11px]">
                  {g.category}
                  {g.colours.length ? ` · ${g.colours.length} ${g.colours.length === 1 ? 'colour' : 'colours'}` : ''}
                  {g.sizes.length ? ` × ${g.sizes.length} ${g.sizes.length === 1 ? 'size' : 'sizes'}` : ''}
                  {!g.colours.length && !g.sizes.length ? ' · one stock code' : ''}
                  {g.lastAt ? ` · last bought ${day(g.lastAt)}` : ' · never bought'}
                </span>
                {g.counted > 0 && (
                  <span className="text-muted-foreground flex items-center gap-1 text-[11px]">
                    <Lock size={10} /> {g.counted} already counted
                  </span>
                )}
                {g.onSheet > 0 && <span className="badge-neutral text-[10px]">{all ? 'all on the sheet' : `${g.onSheet} on the sheet`}</span>}
                {on && <span className="text-primary ml-auto text-[11px] font-medium tabular-nums">→ {rows} {rows === 1 ? 'row' : 'rows'}</span>}
              </div>
              {on && (g.colours.length > 0 || g.sizes.length > 0) && (
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 pl-7">
                  {g.colours.length > 0 && (
                    <div className="flex min-w-[16rem] items-center gap-2">
                      <span className="text-muted-foreground text-xs">Colours</span>
                      <ColourPicker
                        className="form-input h-8 min-w-[14rem] py-1 text-xs"
                        label={`${g.name} colours you have`}
                        choices={g.colours.map((c) => ({ id: c, colour: c, code: '' }))}
                        picked={on.colours}
                        onChange={(colours) => setChoice(g.key, { colours })}
                        allLabel="All colours"
                      />
                    </div>
                  )}
                  {g.sizes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${g.name} sizes you have`}>
                      <span className="text-muted-foreground text-xs">Sizes</span>
                      {g.sizes.length > 1 && (
                        <button
                          type="button"
                          className={cn('rounded-full border px-2.5 py-0.5 text-xs', on.sizes.length === g.sizes.length ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground')}
                          onClick={() => setChoice(g.key, { sizes: on.sizes.length === g.sizes.length ? [] : g.sizes })}
                        >
                          All
                        </button>
                      )}
                      {g.sizes.map((z) => {
                        const zOn = on.sizes.includes(z)
                        return (
                          <button
                            key={z}
                            type="button"
                            aria-pressed={zOn}
                            className={cn('rounded-full border px-2.5 py-0.5 text-xs', zOn ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-foreground hover:border-primary/50')}
                            onClick={() => setChoice(g.key, { sizes: zOn ? on.sizes.filter((x) => x !== z) : [...on.sizes, z] })}
                            data-pick-size={z}
                          >
                            {z}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {rows === 0 && <span className="text-accent text-[11px]">Pick {g.colours.length && !on.colours.length ? 'its colours' : ''}{g.colours.length && !on.colours.length && g.sizes.length && !on.sizes.length ? ' and ' : ''}{g.sizes.length && !on.sizes.length ? 'its sizes' : ''} you have.</span>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
