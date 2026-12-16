'use client'

import { useEffect, useState } from 'react'
import { Check, Lock } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'

/**
 * A finished good's colours (8 Dec 2026, the owner: a finished good is the
 * style — one item, its colours its variants, as a fabric's are): the style's
 * colours as blocks to tick, every one ticked on a new item. Saved, each one
 * ticked is made a variant of the item, with its own code and stock.
 *
 *   - On Edit, the colours it has are ticked and fixed ("made"); a colour
 *     added to the style since is there unticked, to tick and add.
 *   - A colour that already has a finished-goods item of its own (made the old
 *     way, one item per colour) stays with that item: shown, not tickable.
 *   - A style colour not in Masters → Parameters → Colour can't be a variant:
 *     shown, not tickable, until the style's colour is put right — or, for
 *     those who may add colours, "Add to Colours" on it (16 Dec 2026), and it
 *     can be ticked straight away.
 *
 * The value is the colours to make now, never the ones it has already.
 */

interface ColourInfo {
  parameterId?: string
  values: Array<{ id: string; name: string; code: string }>
  /** Colours in the master but switched off there. */
  switchedOff?: string[]
  items: Array<{ id: string; code: string; color: string; parentItemId: string | null; isActive?: boolean }>
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function FinishedGoodColours({
  styleId,
  value,
  onChange,
  itemCode,
  ownColour,
  openExisting,
}: {
  styleId: string
  value: unknown
  onChange: (v: string[]) => void
  /** The item's own code, on Edit: its variants are `CODE/…`. */
  itemCode?: string
  /** On Edit of one made the old way, the style in one colour: that colour, this item's own. */
  ownColour?: string
  /** Opens the style's item already made in this form instead (8 Dec 2026, the owner: use the item already made). */
  openExisting?: (row: Record<string, unknown>) => void
}) {
  const picked = Array.isArray(value) ? (value as string[]) : null
  const [colours, setColours] = useState<string[] | null>(null)
  const [info, setInfo] = useState<ColourInfo | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // Read again after a colour is added to the master here.
  const [reload, setReload] = useState(0)
  const [adding, setAdding] = useState<string | null>(null)
  const mayAddColour = can('masters.parameters', 'create')

  useEffect(() => {
    let live = true
    Promise.all([
      api.get<{ data: { colors: string[] } }>(`/masters/styles/${encodeURIComponent(styleId)}`, { fresh: true }),
      api.get<{ data: ColourInfo }>(`/masters/styles/colours?styleId=${encodeURIComponent(styleId)}`, { fresh: true }),
    ])
      .then(([s, c]) => {
        if (!live) return
        setColours(s.data.colors ?? [])
        setInfo(c.data)
      })
      .catch((err) => live && setProblem(apiErrorMessage(err, "Could not load the style's colours. Is the API running?")))
    return () => {
      live = false
    }
  }, [styleId, reload])

  /** A style colour not in the colour master, added to it, so it can be a variant now. */
  const addToColours = async (c: string) => {
    if (!info?.parameterId) return
    setAdding(c)
    try {
      await api.post('/masters/parameter-values', { parameterId: info.parameterId, name: c })
      // Added to be used: ticked, and the colours read again so it can be.
      onChange([...(picked ?? []).filter((x) => !same(x, c)), c])
      setReload((n) => n + 1)
    } catch (err) {
      setProblem(apiErrorMessage(err, `Could not add ${c} to Masters → Parameters → Colour.`))
    } finally {
      setAdding(null)
    }
  }

  /** How each of the style's colours stands for this item. */
  const standing = (c: string): { kind: 'own' | 'made' | 'taken' | 'missing' | 'free'; code?: string } => {
    if (ownColour && same(ownColour, c)) return { kind: 'own', code: itemCode }
    const item = info?.items.find((i) => same(i.color, c))
    if (item && itemCode && item.code.startsWith(`${itemCode}/`)) return { kind: 'made', code: item.code }
    if (item) return { kind: 'taken', code: item.code }
    if (!info?.values.some((v) => same(v.name, c))) return { kind: 'missing' }
    return { kind: 'free' }
  }
  const free = (colours ?? []).filter((c) => standing(c).kind === 'free')

  // A new item starts with every colour it can take ticked; on Edit, none of the new ones —
  // unless opened for a colour (from an order's Add item), which stays ticked if it can be.
  useEffect(() => {
    if (!colours || !info) return
    if (picked !== null) {
      const ok = picked.filter((c) => free.some((f) => same(f, c)))
      if (ok.length !== picked.length) onChange(ok)
      return
    }
    onChange(itemCode ? [] : free)
    // Once, when the style's colours have loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colours, info])

  if (problem) return <p className="text-sm text-red-400">{problem}</p>
  if (!colours || !info) return <p className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading the style's colours…</p>
  if (!colours.length) return <p className="warn-text text-sm">This style has no colours yet. Add them on the style first.</p>

  const on = picked ?? []
  const isOn = (c: string) => on.some((x) => same(x, c))
  const toggle = (c: string) => onChange(isOn(c) ? on.filter((x) => !same(x, c)) : [...on, c])
  const made = colours.filter((c) => standing(c).kind === 'made').length
  // On a new item: the style's items made already, each once (a colour variant counts as its item).
  const theirs = itemCode
    ? []
    : [...new Map(info.items.map((i) => [i.parentItemId ?? i.id, { id: i.parentItemId ?? i.id, code: i.code.split('/')[0] }])).values()]
  const useExisting = async (id: string, code: string) => {
    try {
      const r = await api.get<{ data: Record<string, unknown> }>(`/masters/items/${encodeURIComponent(id)}`, { fresh: true })
      if (openExisting) openExisting(r.data)
    } catch (err) {
      setProblem(apiErrorMessage(err, `Could not open ${code}.`))
    }
  }

  return (
    <div className="border-border space-y-2 rounded-lg border p-3" data-fg-colours>
      {theirs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs" data-fg-existing>
          <span className="text-foreground min-w-0 flex-1">
            This style already has its finished-goods item <span className="font-mono font-medium">{theirs.map((t) => t.code).join(', ')}</span>. Use it to add colours or change it, or make a new item here.
          </span>
          {openExisting &&
            theirs.map((t) => (
              <button key={t.id} type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => void useExisting(t.id, t.code)}>
                Use {t.code}
              </button>
            ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-muted-foreground font-semibold uppercase tracking-wide">The style&apos;s colours</span>
        {free.length > 1 && (
          <>
            <button type="button" className="text-primary font-medium hover:underline" onClick={() => onChange(free)}>
              Tick all
            </button>
            <button type="button" className="text-primary font-medium hover:underline" onClick={() => onChange([])}>
              Untick all
            </button>
          </>
        )}
        <span className="text-foreground ml-auto tabular-nums">
          {made ? `${made} made · ` : ''}
          {on.length} {itemCode ? 'to add' : 'ticked'}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colours">
        {colours.map((c) => {
          const s = standing(c)
          const code = info.values.find((v) => same(v.name, c))?.code
          if (s.kind === 'free') {
            const ticked = isOn(c)
            return (
              <button
                key={c}
                type="button"
                aria-pressed={ticked}
                data-colour={c}
                onClick={() => toggle(c)}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                  ticked ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                }`}
              >
                <span className={`flex h-4 w-4 items-center justify-center rounded border ${ticked ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                  {ticked && <Check size={11} />}
                </span>
                {c}
                {code && <span className="text-muted-foreground font-mono text-[10px]">{code}</span>}
              </button>
            )
          }
          return (
            <span
              key={c}
              data-colour={c}
              title={
                s.kind === 'own'
                  ? `${c} is this item's own colour; it becomes one of its variants when colours are added`
                  : s.kind === 'made'
                  ? `${c} is made: ${s.code}`
                  : s.kind === 'taken'
                    ? `${c} has its own finished-goods item, ${s.code}, made before colours were variants; it stays with it`
                    : `${c} is not in Masters → Parameters → Colour: put the style's colour right first`
              }
              className={`flex cursor-not-allowed items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm ${
                s.kind === 'made' || s.kind === 'own' ? 'border-primary/40 bg-primary/5 text-foreground' : 'border-border text-muted-foreground opacity-60'
              }`}
            >
              {s.kind === 'made' || s.kind === 'own' ? <Check size={12} className="text-primary" /> : <Lock size={11} />}
              {c}
              <span className="text-muted-foreground text-[10px]">
                {s.kind === 'own'
                  ? 'this item'
                  : s.kind === 'made'
                    ? 'made'
                    : s.kind === 'taken'
                      ? `own item ${s.code}${info.items.find((i) => i.code === s.code)?.isActive === false ? ' · switched off' : ''}`
                      : info.switchedOff?.some((x) => same(x, c))
                        ? 'switched off in Colours'
                        : 'not in Colours'}
              </span>
              {s.kind === 'missing' && mayAddColour && info.parameterId && !info.switchedOff?.some((x) => same(x, c)) && (
                <button
                  type="button"
                  className="text-primary ml-1 cursor-pointer text-[11px] font-medium hover:underline disabled:opacity-50"
                  onClick={() => void addToColours(c)}
                  disabled={adding !== null}
                  title={`Add ${c} to Masters → Parameters → Colour, so it can be ticked`}
                >
                  {adding === c ? 'Adding…' : 'Add to Colours'}
                </button>
              )}
            </span>
          )
        })}
      </div>
      <p className="form-help mt-0">
        {ownColour
          ? `Tick colours to add them: ${itemCode} becomes the style's item, and each colour — ${ownColour} too — a variant of it. Not while ${itemCode} has stock or documents of its own.`
          : itemCode
          ? 'Tick a colour to add it as a variant of this item. A colour that is made stays.'
          : 'Each colour ticked becomes a variant of this one item, with its own code and stock. Untick any not wanted now; add them later on Edit.'}
      </p>
    </div>
  )
}
