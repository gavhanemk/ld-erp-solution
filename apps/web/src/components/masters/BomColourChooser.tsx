'use client'

import { useMemo, useState } from 'react'
import { Loader2, Palette, Search } from 'lucide-react'
import { Dot } from '@/components/purchase/VariantChips'
import { cn } from '@/lib/utils'

const key = (s: string) => s.trim().toLowerCase()
/** Unticked colours named in the summary before "+N more". */
const NAMED = 3

/**
 * The BOM's colours on a style with many of them (23 Dec 2026, the owner: a style with 61 colours). One chip a colour
 * was a wall of 61; this says how many are on the BOM and which are not, and Choose colours opens a list to search,
 * tick and untick, applied together — each colour going through the same steps as a chip: its lines set aside when
 * taken off, back when ticked again, a line in its colour added to every colour-wise material.
 */
export function BomColourChooser({
  options,
  ticked,
  frozen,
  busy,
  onApply,
  onOther = {},
}: {
  /** Every colour that can be on the BOM: the style's, and any the BOM had that the style no longer has. */
  options: string[]
  ticked: string[]
  frozen: boolean
  busy: boolean
  onApply: (add: string[], drop: string[]) => void
  /** Colours on another BOM of the style, by colour (trimmed, lower case): that BOM's version, "v1.0". */
  onOther?: Record<string, string>
}) {
  const others = options.filter((c) => onOther[key(c)])
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Set<string>>(new Set())
  const [find, setFind] = useState('')

  const on = useMemo(() => new Set(ticked.map(key)), [ticked])
  const off = options.filter((c) => !on.has(key(c)))
  const shown = options.filter((c) => key(c).includes(key(find)))
  const add = options.filter((c) => draft.has(key(c)) && !on.has(key(c)))
  const drop = options.filter((c) => !draft.has(key(c)) && on.has(key(c)))

  const start = () => {
    setDraft(new Set(ticked.map(key)))
    setFind('')
    setOpen(true)
  }
  const setMany = (cs: string[], value: boolean) =>
    setDraft((d) => {
      const next = new Set(d)
      for (const c of cs) {
        if (value) next.add(key(c))
        else next.delete(key(c))
      }
      return next
    })

  return (
    <div className="mt-1.5 space-y-2" id="bom-colour" data-colour-chooser>
      <div className="border-border bg-card flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 text-sm">
        <span className="flex items-center gap-1.5">
          <Palette size={14} className="text-muted-foreground" aria-hidden />
          <b className="tabular-nums">{options.length} colours</b>
          <span className="text-muted-foreground">·</span>
          <span className={cn('tabular-nums', off.length ? 'text-foreground' : 'text-primary font-medium')}>
            {ticked.length} on this BOM
          </span>
        </span>
        {off.length > 0 && (
          <span className="text-muted-foreground text-xs" title={off.join(', ')}>
            Not on it: {off.slice(0, NAMED).join(', ')}
            {off.length > NAMED ? ` +${off.length - NAMED} more` : ''}
          </span>
        )}
        {others.length > 0 && (
          <span className="text-muted-foreground text-xs" title={others.map((c) => `${c}: ${onOther[key(c)]}`).join(', ')}>
            {others.length} on {others.length === 1 ? 'another BOM' : 'other BOMs'}
          </span>
        )}
        <button
          type="button"
          className="btn-secondary ml-auto !h-8 !px-3 text-xs"
          onClick={() => (open ? setOpen(false) : start())}
          aria-expanded={open}
          disabled={busy}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : null}
          {open ? 'Close' : frozen ? 'See colours' : 'Choose colours'}
        </button>
      </div>

      {open && (
        <div className="border-border bg-card rounded-lg border" role="dialog" aria-label="Choose the BOM's colours">
          <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2">
            <label className="relative">
              <span className="sr-only">Find a colour</span>
              <Search size={12} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
              <input
                type="search"
                className="form-input !h-8 w-48 !pl-7 !text-xs"
                placeholder="Find a colour"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                autoFocus
              />
            </label>
            {!frozen && (
              <>
                <button type="button" className="text-primary text-xs font-semibold hover:underline" onClick={() => setMany(shown, true)}>
                  Tick {find ? 'shown' : 'all'}
                </button>
                <button type="button" className="text-primary text-xs font-semibold hover:underline" onClick={() => setMany(shown, false)}>
                  Untick {find ? 'shown' : 'all'}
                </button>
              </>
            )}
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
              {draft.size} of {options.length} ticked{find ? ` · showing ${shown.length}` : ''}
            </span>
          </div>
          {/* As many columns as fit, each wide enough for a colour's name: the box is half the window on a laptop. */}
          <div className="grid max-h-64 grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-3 gap-y-0.5 overflow-y-auto p-2">
            {shown.length === 0 && <p className="text-muted-foreground col-span-full px-1 py-2 text-xs">No colour matches.</p>}
            {shown.map((c) => (
              <label key={c} className={cn('hover:bg-secondary flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm', frozen && 'cursor-default')}>
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={draft.has(key(c))}
                  disabled={frozen}
                  onChange={(e) => setMany([c], e.target.checked)}
                />
                <Dot name={c} />
                <span className="truncate" title={c}>
                  {c}
                </span>
                {onOther[key(c)] && (
                  <span data-other-bom className="bg-secondary text-muted-foreground ml-auto shrink-0 rounded px-1 text-[10px] font-medium" title={`Also on BOM ${onOther[key(c)]}`}>
                    {onOther[key(c)]}
                  </span>
                )}
              </label>
            ))}
          </div>
          {!frozen && (
            <div className="border-border flex flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
              <span className="text-muted-foreground mr-auto text-xs">
                {add.length || drop.length
                  ? [add.length ? `${add.length} to add` : null, drop.length ? `${drop.length} to take off` : null].filter(Boolean).join(' · ')
                  : 'No change yet'}
              </span>
              <button type="button" className="btn-secondary !h-8 !px-3 text-xs" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !h-8 !px-3 text-xs"
                disabled={!add.length && !drop.length}
                onClick={() => {
                  onApply(add, drop)
                  // A refusal ("keeps at least one colour") leaves the list open, so the picks can be changed.
                  if (draft.size > 0) setOpen(false)
                }}
              >
                Apply
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
