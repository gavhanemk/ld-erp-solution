'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, Check, Plus } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { ValuePicker } from '@/components/masters/VariantMatrix'
import type { Value } from '@/components/masters/variantCombos'

/**
 * A style's colours, picked from the Parameter Master's Colour list (2 Dec
 * 2026, the owner: one spelling everywhere) — the same searchable dropdown as
 * the New Item form since 8 Dec 2026. The value stays a list of colour names
 * (Style.colors), each the master's spelling, kept in the master's order.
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
  mayAdd: mayAddHere,
  addColour,
}: {
  value: unknown
  onChange: (v: string[]) => void
  /** The style being edited; none for a new one. */
  styleId?: string
  /**
   * A sample's style form (14 Dec 2026): whoever may make the sample's style
   * adds the buyer's colour, through the sample's own door. Masters → Styles
   * leaves both out: the Parameters right, and Masters' own add.
   */
  mayAdd?: boolean
  addColour?: (name: string) => Promise<Value>
}) {
  const list = Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []
  const [data, setData] = useState<Data | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const mayAdd = mayAddHere ?? can('masters.parameters', 'create')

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
  /** Several at once (Select all, Clear, a pasted list): one new list; a colour a finished-goods item is in stays. */
  const setMany = (ids: string[], on: boolean) => {
    setNote(null)
    const vs = ids.map((id) => master.find((v) => v.id === id)).filter((v): v is Value => Boolean(v))
    if (on) return onChange(ordered([...list, ...vs.filter((v) => !onStyle(v)).map((v) => v.name)]))
    const kept: string[] = []
    let next = list
    for (const v of vs) {
      const had = onStyle(v)
      if (!had) continue
      if (itemFor(had).length) kept.push(had)
      else next = next.filter((c) => c !== had)
    }
    onChange(next)
    if (kept.length) setNote(`${kept.join(', ')} ${kept.length === 1 ? 'stays' : 'stay'}: finished-goods items are in ${kept.length === 1 ? 'it' : 'them'}, and their items and stock depend on the colour.`)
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
      const v = addColour ? await addColour(c) : (await api.post<{ data: Value }>('/masters/parameter-values', { parameterId: data.parameterId, name: c })).data
      setData((d) => (d ? { ...d, values: [...d.values, { id: v.id, name: v.name, code: v.code }] } : d))
      setNote(`${v.name} (${v.code}) added to Masters → Parameters → Colour.`)
    } catch (err) {
      setNote(apiErrorMessage(err, `Could not add ${c} to Colours. Is the API running?`))
    } finally {
      setBusy(null)
    }
  }

  const byId = new Map(master.map((v) => [v.id, v]))
  return (
    <div className="space-y-2" data-style-colours>
      {/*
       * One searchable dropdown, as on the New Item form (8 Dec 2026, the owner:
       * the chips were a mess with many colours): picked ones as tags, the list
       * filtered as you type, "+ New colour" at its foot.
       */}
      <ValuePicker
        parameter={{ id: data.parameterId, code: 'COLOUR', name: 'Colour', values: master }}
        values={master}
        isTicked={(id) => Boolean(byId.get(id) && onStyle(byId.get(id)!))}
        isMade={() => false}
        onToggle={(id) => {
          const v = byId.get(id)
          if (v) toggle(v)
        }}
        onSetMany={setMany}
        readOnly={false}
        mayAdd={mayAdd}
        onAdded={added}
        hideLabel
        owner="style"
        addValue={addColour}
      />
      {master.length === 0 && <p className="text-muted-foreground text-sm">No colours in Masters → Parameters yet.</p>}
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
      <p className="form-help mt-0">
        {list.length ? `${list.length} picked. ` : ''}Pick each colour the style is made in: type to search. A finished-goods item is one style in one colour.
      </p>
    </div>
  )
}
