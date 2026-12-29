'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, Check, Download, Loader2, Lock, PackagePlus, Plus, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { ColourPicker } from '@/components/sales/ColourPicker'
import { download, type CountItem } from './CountSheet'

/*
 * Add items to the count sheet (26 Dec 2026, the owner: "I don't need all", then "a clean UI like spreadsheets"): a
 * window over the sheet, not a list on the page. Every raw material, one line per item (BUTTON, not its fourteen stock
 * codes), narrowed by category and a search; tick the ones you have and, for an item in colours and sizes, only the
 * colours and sizes you have — those, and only those, become rows. Nothing is ticked for you. "Only items bought
 * before" hides what was never purchased (rarely in stock).
 */

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }) : null)

/** One item to pick: an item with its colour and size variants, or an item with none. */
export interface PickItem {
  key: string
  name: string
  code: string
  categoryId: string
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
      ({
        key: k,
        name: it.parent?.name ?? it.name,
        code: it.parent?.code ?? it.code,
        categoryId: it.categoryId,
        category: it.category,
        codes: [],
        colours: [],
        sizes: [],
        lastAt: null,
        bought: false,
        onSheet: 0,
        counted: 0,
      } as PickItem)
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

/** Every stock code of this item is already on the sheet: its own checkbox is disabled for the same reason. */
const fullyOnSheet = (g: PickItem) => g.onSheet === g.codes.length

/**
 * Tick (or untick) every eligible item among `shown` at once (29 Dec 2026, the owner: too many clicks to
 * tick many items — colours already got "Select all" on 26 Dec, items never did). An item already entirely
 * on the sheet is left out, the same way its own checkbox is already disabled. Ticking never picks an
 * item's colours or sizes, and never touches the choices of an item already ticked.
 */
export function toggleAllPicked(shown: PickItem[], picked: Map<string, Choice>): Map<string, Choice> {
  const eligible = shown.filter((g) => !fullyOnSheet(g))
  const allOn = eligible.length > 0 && eligible.every((g) => picked.has(g.key))
  const next = new Map(picked)
  for (const g of eligible) {
    if (allOn) next.delete(g.key)
    else if (!next.has(g.key)) next.set(g.key, { colours: [], sizes: [] })
  }
  return next
}

export function CountPickerDialog({
  items,
  categories,
  onSheet,
  onAdd,
  onClose,
  storeId,
}: {
  /** Every raw-material stock code; null while it is read. */
  items: CountItem[] | null
  categories: Array<{ id: string; name: string }>
  /** Stock codes already on the count sheet. */
  onSheet: Set<string>
  /** The stock codes picked, to come in as rows. */
  onAdd: (codes: CountItem[]) => void
  onClose: () => void
  /** The entry's store, for the blank sheet's own "Store" column. */
  storeId: string
}) {
  const [find, setFind] = useState('')
  const [cat, setCat] = useState<string>('')
  const [boughtOnly, setBoughtOnly] = useState(true)
  const [picked, setPicked] = useState<Map<string, Choice>>(new Map())
  const [dlBusy, setDlBusy] = useState(false)
  const [dlError, setDlError] = useState<string | null>(null)
  const groups = useMemo(() => groupItems(items ?? [], onSheet), [items, onSheet])
  // One item can be ticked from any list of thousands (29 Dec 2026, the final review: "Tick all" on
  // every raw material made every lookup by key an O(items) scan) — a lookup map keeps it O(1).
  const byKey = useMemo(() => new Map(groups.map((g) => [g.key, g] as const)), [groups])
  const inCat = groups.filter((g) => !cat || g.categoryId === cat)
  const shown = inCat.filter((g) => {
    if (boughtOnly && !g.bought && !picked.has(g.key)) return false
    const q = key(find)
    return !q || key(g.name).includes(q) || key(g.code).includes(q) || g.codes.some((c) => key(c.code).includes(q))
  })
  const hiddenNever = boughtOnly ? inCat.filter((g) => !g.bought).length : 0
  const eligible = shown.filter((g) => !fullyOnSheet(g))
  const allOn = eligible.length > 0 && eligible.every((g) => picked.has(g.key))

  /** The stock codes an item's choice makes: its colours × sizes picked (all of a dimension it does not have). */
  const codesOf = (g: PickItem, c: Choice) =>
    g.codes.filter(
      (it) => !onSheet.has(it.id) && (!g.colours.length || c.colours.some((x) => key(x) === key(it.colour))) && (!g.sizes.length || c.sizes.some((z) => key(z) === key(it.size))),
    )
  const total = [...picked.entries()].reduce((s, [k, c]) => {
    const g = byKey.get(k)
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
  const add = () => {
    const codes = [...picked.entries()].flatMap(([k, c]) => {
      const g = byKey.get(k)
      return g ? codesOf(g, c) : []
    })
    if (codes.length) onAdd(codes)
  }
  const countIn = (id: string) => groups.filter((g) => g.categoryId === id && (!boughtOnly || g.bought)).length
  // Independent of "Only items bought before" (29 Dec 2026, the final review: the old count hid the button
  // for a category where almost nothing had ever been bought — opening stock's normal case).
  const catCount = inCat.length
  const catName = cat ? categories.find((c2) => c2.id === cat)?.name : null
  const downloadCategory = async () => {
    setDlBusy(true)
    setDlError(null)
    try {
      const q = new URLSearchParams()
      if (cat) q.set('categoryIds', cat)
      if (storeId) q.set('storeId', storeId)
      await download(`/inventory/opening-stock/count-sheet${q.size ? `?${q}` : ''}`)
    } catch (err) {
      setDlError(err instanceof Error ? err.message : 'Could not make the sheet.')
    } finally {
      setDlBusy(false)
    }
  }

  return (
    <FormFrame
      icon={PackagePlus}
      title="Add items to count"
      subtitle="Tick only the items you have, then their colours and sizes. Nothing is ticked for you."
      width="max-w-5xl"
      sheet
      primaryInHeader={false}
      onClose={onClose}
      primary={
        <button type="button" className="btn-primary" disabled={!total} onClick={add} data-add-picked>
          <Plus size={15} /> Add {total || ''} {total === 1 ? 'row' : 'rows'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      footerNote={`${picked.size} ${picked.size === 1 ? 'item' : 'items'} ticked · ${total} ${total === 1 ? 'row' : 'rows'} to add`}
    >
      <div className="space-y-3" data-count-picker>
        {/* Categories as tabs, a search over all, and the "bought before" narrowing. */}
        <div className="border-border flex flex-wrap items-center gap-1 border-b pb-2" role="tablist" aria-label="Category">
          {[{ id: '', name: 'All' }, ...categories].map((c) => {
            const on = cat === c.id
            const n = c.id ? countIn(c.id) : groups.filter((g) => !boughtOnly || g.bought).length
            return (
              <button
                key={c.id || 'all'}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => {
                  setCat(c.id)
                  setDlError(null)
                }}
                className={cn('rounded-md px-2.5 py-1 text-xs', on ? 'bg-primary/10 text-primary font-semibold' : 'text-muted-foreground hover:text-foreground')}
                data-pick-category={c.name}
              >
                {c.name} <span className="tabular-nums opacity-70">{n}</span>
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[16rem] flex-1">
            <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <input autoFocus className="form-input h-9 pl-9 text-sm" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an item by its name or code…" aria-label="Find an item" />
          </div>
          <label className="text-foreground flex items-center gap-1.5 text-xs" title="Items never bought are rarely in stock">
            <input type="checkbox" className="h-3.5 w-3.5" checked={boughtOnly} onChange={(e) => setBoughtOnly(e.target.checked)} data-bought-only />
            Only items bought before
            {hiddenNever > 0 && <span className="text-muted-foreground">({hiddenNever} never bought hidden)</span>}
          </label>
          {eligible.length > 1 && (
            <button type="button" className="btn-secondary h-7 px-2 py-0 text-xs" onClick={() => setPicked((m) => toggleAllPicked(shown, m))} data-tick-all>
              {allOn ? 'Untick' : 'Tick'} all {eligible.length}
              {find.trim() ? ' matching' : ''}
            </button>
          )}
          {catCount > 0 && (
            <button
              type="button"
              className="btn-ghost h-7 px-2 py-0 text-xs"
              disabled={dlBusy}
              title="A blank sheet of these items, to fill in Excel and upload — every one, not only what the filters above show"
              onClick={() => void downloadCategory()}
              data-download-category
            >
              {dlBusy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Blank sheet: {catName ? `all ${catCount} in ${catName}` : `every item (${catCount})`}
            </button>
          )}
        </div>
        {dlError && (
          <p className="flex items-center gap-1.5 text-sm text-red-400" role="alert">
            <AlertTriangle size={14} /> {dlError}
          </p>
        )}

        {!items ? (
          <p className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
            <Loader2 size={14} className="animate-spin" /> Reading the items…
          </p>
        ) : (
          <ul className="border-border divide-border/60 max-h-[55vh] divide-y overflow-y-auto rounded-lg border" aria-label="Items to count">
            {shown.length === 0 && (
              <li className="text-muted-foreground px-3 py-6 text-center text-xs">{find.trim() ? `No item matches “${find.trim()}”.` : 'Nothing bought before here: untick “Only items bought before” to see every item.'}</li>
            )}
            {shown.map((g) => {
              const on = picked.get(g.key)
              const rows = on ? codesOf(g, on).length : 0
              const all = fullyOnSheet(g)
              return (
                <li key={g.key} className={cn('px-3 py-2', on && 'bg-primary/5')} data-pick-item={g.code}>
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
                      {rows === 0 && (
                        <span className="text-accent text-[11px]">
                          Pick {g.colours.length && !on.colours.length ? 'its colours' : ''}
                          {g.colours.length && !on.colours.length && g.sizes.length && !on.sizes.length ? ' and ' : ''}
                          {g.sizes.length && !on.sizes.length ? 'its sizes' : ''} you have.
                        </span>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </FormFrame>
  )
}
