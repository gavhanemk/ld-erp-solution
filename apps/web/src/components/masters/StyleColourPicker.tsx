'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, Plus } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { NewValueBox } from '@/components/masters/VariantMatrix'
import type { Value } from '@/components/masters/variantCombos'

/**
 * A style's colours, picked from the Parameter Master's Colour list (2 Dec
 * 2026, the owner: one spelling everywhere) — the same chips as the New Item
 * form. The value stays a list of colour names (Style.colors), each the
 * master's spelling, kept in the master's order.
 *
 *   - "+ New colour" adds one to the master on the spot and ticks it.
 *   - A colour the style had before the master (typed free text) shows ticked,
 *     marked "not in Colours master", with "Add to Colours" — never dropped.
 *   - A colour a finished-goods item of the style is in can't be unticked:
 *     its item and stock depend on it (the server refuses it too).
 */

interface Data {
  parameterId: string
  values: Value[]
  switchedOff: string[]
  items: Array<{ code: string; color: string }>
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const key = (s: string) => s.toLowerCase().replace(/\s+/g, '')

export function StyleColourPicker({
  value,
  onChange,
  styleId,
}: {
  value: unknown
  onChange: (v: string[]) => void
  /** The style being edited; none for a new one. */
  styleId?: string
}) {
  const list = Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []
  const [data, setData] = useState<Data | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const mayAdd = can('masters.parameters', 'create')

  useEffect(() => {
    let live = true
    api
      .get<{ data: Data }>(`/masters/styles/colours${styleId ? `?styleId=${encodeURIComponent(styleId)}` : ''}`, { fresh: true })
      .then((r) => live && setData(r.data))
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load the Colours master. Is the API running?')))
    return () => {
      live = false
    }
  }, [styleId])

  if (!data) {
    return problem ? (
      <div className="form-readout min-h-[2.625rem] text-sm text-red-400" role="alert">
        {problem}
      </div>
    ) : (
      <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading the Colours master…</div>
    )
  }

  const master = data.values
  // The style's colour standing for a master value, in the style's own spelling.
  const onStyle = (v: Value) => list.find((c) => same(c, v.name))
  const others = list.filter((c) => !master.some((v) => same(v.name, c)))
  const itemFor = (c: string) => data.items.filter((i) => same(i.color, c))

  /** Master order first, then the colours not in the master, as they were. */
  const ordered = (names: string[]) => [
    ...master.map((v) => names.find((c) => same(c, v.name))).filter((c): c is string => Boolean(c)),
    ...names.filter((c) => !master.some((v) => same(v.name, c))),
  ]

  const toggle = (v: Value) => {
    setNote(null)
    const had = onStyle(v)
    if (had) {
      const items = itemFor(had)
      if (items.length) {
        setNote(`${had} stays: the finished-goods item ${items.map((i) => i.code).join(', ')} is in it, and its item and stock depend on the colour.`)
        return
      }
      onChange(list.filter((c) => c !== had))
    } else onChange(ordered([...list, v.name]))
  }
  const dropOther = (c: string) => {
    setNote(null)
    const items = itemFor(c)
    if (items.length) {
      setNote(`${c} stays: the finished-goods item ${items.map((i) => i.code).join(', ')} is in it, and its item and stock depend on the colour.`)
      return
    }
    onChange(list.filter((x) => x !== c))
  }

  const added = (v: Value) => {
    setData((d) => (d ? { ...d, values: [...d.values.filter((x) => x.id !== v.id), v] } : d))
    // Ticked in the master's spelling; one already listed in another spelling keeps the style's.
    if (!list.some((c) => same(c, v.name))) onChange([...ordered(list), v.name])
  }
  /** "Add to Colours": the style's own spelling becomes a master value. */
  const addToMaster = async (c: string) => {
    setBusy(c)
    setNote(null)
    try {
      const r = await api.post<{ data: Value }>('/masters/parameter-values', { parameterId: data.parameterId, name: c })
      setData((d) => (d ? { ...d, values: [...d.values, { id: r.data.id, name: r.data.name, code: r.data.code }] } : d))
      setNote(`${r.data.name} (${r.data.code}) added to Masters → Parameters → Colour.`)
    } catch (err) {
      setNote(apiErrorMessage(err, `Could not add ${c} to Colours. Is the API running?`))
    } finally {
      setBusy(null)
    }
  }

  const count = list.length
  return (
    <div className="border-border space-y-2 rounded-lg border p-3" data-style-colours>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">From Masters → Parameters → Colour</p>
        {mayAdd && !adding && (
          <button
            ref={newButton}
            type="button"
            className="btn-ghost text-primary h-6 gap-1 px-1.5 py-0 text-xs"
            onClick={() => setAdding(true)}
            title="Add a colour to Masters → Parameters and tick it here"
          >
            <Plus size={12} /> New colour
          </button>
        )}
        <span className={`ml-auto text-xs tabular-nums ${count ? 'text-foreground' : 'text-muted-foreground'}`}>{count} ticked</span>
      </div>
      {adding && (
        <NewValueBox
          parameter={{ id: data.parameterId, code: 'COLOUR', name: 'Colour', values: master }}
          note="Added to Masters → Parameters → Colour for every style and item, and ticked here."
          onAdded={(v) => {
            added(v)
            setAdding(false)
            requestAnimationFrame(() => newButton.current?.focus())
          }}
          onCancel={() => {
            setAdding(false)
            requestAnimationFrame(() => newButton.current?.focus())
          }}
        />
      )}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colours">
        {master.map((v) => {
          const had = onStyle(v)
          const on = Boolean(had)
          const fixed = had ? itemFor(had).length > 0 : false
          return (
            <button
              key={v.id}
              type="button"
              aria-pressed={on}
              data-colour={v.name}
              onClick={() => toggle(v)}
              title={
                fixed
                  ? `${v.name} has a finished-goods item for this style, so it stays`
                  : had && had !== v.name
                    ? `Kept as “${had}” on this style; the master spells it ${v.name}`
                    : `${v.name} (${v.code})`
              }
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
              }`}
            >
              {on && <Check size={12} className="text-primary" />}
              {v.name}
              <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
              {had && had !== v.name && <span className="text-muted-foreground text-[10px]">as “{had}”</span>}
            </button>
          )
        })}
        {master.length === 0 && <p className="text-muted-foreground text-sm">No colours in Masters → Parameters yet.</p>}
      </div>
      {others.length > 0 && (
        <div className="space-y-1.5 border-t border-dashed pt-2" data-not-in-master>
          <p className="text-muted-foreground text-xs">Typed on this style before the Colours master — kept until you change them:</p>
          <div className="flex flex-wrap gap-1.5">
            {others.map((c) => {
              const near = master.find((v) => key(v.name) === key(c))
              const off = data.switchedOff.some((n) => same(n, c))
              return (
                <span key={c} className="border-primary bg-primary/10 text-foreground flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm">
                  <Check size={12} className="text-primary" />
                  {c}
                  <span className="badge-warning text-[10px]">{off ? 'switched off in Colours' : 'not in Colours master'}</span>
                  {near ? (
                    <span className="text-muted-foreground text-[10px]">master has “{near.name}”: rename it with Colour check on the Styles page</span>
                  ) : (
                    !off &&
                    mayAdd && (
                      <button type="button" className="btn-ghost text-primary h-6 px-1.5 py-0 text-xs" disabled={busy === c} onClick={() => void addToMaster(c)}>
                        <Plus size={11} /> {busy === c ? 'Adding…' : 'Add to Colours'}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    className="btn-ghost text-muted-foreground h-6 px-1.5 py-0 text-xs"
                    onClick={() => dropOther(c)}
                    title={`Take ${c} off this style`}
                    aria-label={`Take ${c} off this style`}
                  >
                    Untick
                  </button>
                </span>
              )
            })}
          </div>
        </div>
      )}
      {note && (
        <p className="flex items-center gap-1.5 text-xs" role="status">
          <AlertCircle size={13} className="text-muted-foreground shrink-0" /> {note}
        </p>
      )}
      <p className="form-help mt-0">Tick each colour the style is made in. A finished-goods item is one style in one colour.</p>
    </div>
  )
}
