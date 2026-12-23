'use client'

import { useState } from 'react'
import { Search, Split } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { Dot } from '@/components/purchase/VariantChips'
import { cn } from '@/lib/utils'

const key = (s: string) => s.trim().toLowerCase()

/**
 * Some colours of a BOM onto a BOM of their own (23 Dec 2026, the owner: "what if the user needs a separate BOM for
 * some colours?"). The colours are picked here; the BOM window then opens new for them, copied from this BOM, as a
 * draft. Orders keep using this BOM for them until the new one is approved, and approving it moves them off this
 * one — the rule approving already follows. Every colour is refused: that is a new version of this BOM, not a
 * separate one.
 */
export function BomSeparateDialog({
  bom,
  colours,
  onPick,
  onClose,
  layer,
}: {
  bom: { version: string; status: string; style?: { code: string } | null }
  /** The BOM's colours: its own, or the style's for one made for every colour. */
  colours: string[]
  onPick: (colours: string[]) => void
  onClose: () => void
  /** Opened over the BOM window, which is itself a window. */
  layer?: string
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [find, setFind] = useState('')
  const [error, setError] = useState<string | null>(null)
  const shown = colours.filter((c) => key(c).includes(key(find)))
  const chosen = colours.filter((c) => picked.has(key(c)))
  const label = `v${bom.version}`

  const start = () => {
    if (!chosen.length) return setError('Tick the colours that get a BOM of their own.')
    if (chosen.length === colours.length)
      return setError(`Leave at least one colour on ${label}. To change every colour, edit ${label}: a change makes a new version.`)
    onPick(chosen)
  }

  return (
    <FormFrame
      icon={Split}
      title="Make a separate BOM"
      subtitle={`For some colours of ${bom.style?.code ?? 'this style'} ${label}`}
      width="max-w-2xl"
      error={error}
      onClose={onClose}
      layer={layer}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={start}>
          <Split size={15} />
          {chosen.length ? `Start a separate BOM for ${chosen.length} ${chosen.length === 1 ? 'colour' : 'colours'}` : 'Start a separate BOM'}
        </button>
      }
    >
      <div className="space-y-3">
        <p className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-sm text-foreground">
          A new draft BOM for the colours you tick, copied from {label}: you see what is copied before anything is saved.
          Orders keep using {label} for them until you approve the new one; approving it moves them off {label}.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Find a colour</span>
            <Search size={12} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
            <input
              type="search"
              className="form-input !h-8 w-52 !pl-7 !text-xs"
              placeholder="Find a colour"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              autoFocus
            />
          </label>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">
            {chosen.length} of {colours.length} ticked
          </span>
        </div>
        <div className="border-border grid max-h-72 grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-3 gap-y-0.5 overflow-y-auto rounded-lg border p-2">
          {shown.length === 0 && <p className="text-muted-foreground col-span-full px-1 py-2 text-xs">No colour matches.</p>}
          {shown.map((c) => (
            <label key={c} className={cn('hover:bg-secondary flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm', picked.has(key(c)) && 'bg-primary/5')}>
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={picked.has(key(c))}
                onChange={(e) => {
                  setError(null)
                  setPicked((p) => {
                    const next = new Set(p)
                    if (e.target.checked) next.add(key(c))
                    else next.delete(key(c))
                    return next
                  })
                }}
              />
              <Dot name={c} />
              <span className="truncate" title={c}>
                {c}
              </span>
            </label>
          ))}
        </div>
      </div>
    </FormFrame>
  )
}
