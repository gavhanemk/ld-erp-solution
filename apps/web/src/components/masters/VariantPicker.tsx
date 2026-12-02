'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, Check, Loader2, Palette, Plus } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { freshVariants, ItemVariantsDialog, PREVIEW_CODES, valuesKey } from '@/components/masters/ItemVariantsDialog'

/**
 * An item's colours and sizes, ticked on its own form (1 Dec 2026): the
 * values its category comes in, from the Parameter Master. Saving the item
 * makes one variant for each combination (lib/variants on the server), so
 * nothing more has to be done after Save. Leaving them all unticked makes one
 * plain item; its colours and sizes can still be ticked later, on its Edit
 * (the same panel) or from the Items list.
 *
 * The value is { parameterId: [valueId, …] }, sent with the item as
 * `variantValues`.
 *
 * An item with variants already shows ParentVariantPicker (below) instead
 * (2 Dec 2026): the colours and sizes it has, ticked and fixed, and new ones
 * to add.
 */

interface Value {
  id: string
  name: string
  code: string
}
interface Parameter {
  id: string
  code: string
  name: string
  values: Value[]
}
export type Ticked = Record<string, string[]>

/** How many variants the ticks make: the product of each parameter ticked. */
export function variantCount(ticked: Ticked): number {
  const lists = Object.values(ticked).filter((ids) => ids.length > 0)
  return lists.length ? lists.reduce((n, ids) => n * ids.length, 1) : 0
}

const plural = (n: number, word: string) => `${n} ${word.toLowerCase()}${n === 1 ? '' : 's'}`

export function VariantPicker({
  categoryId,
  value,
  onChange,
  locked,
  typedColour,
}: {
  /** The sub-category picked, or the main category when it has none. */
  categoryId: string
  value: unknown
  onChange: (v: Ticked) => void
  /** An item with variants, or a variant: its colours and sizes are kept in its Variants window instead. */
  locked: boolean
  /** A saved item's colour typed on it before colours were ticked, shown read-only. */
  typedColour?: string
}) {
  const [params, setParams] = useState<Parameter[] | null>(null)
  // The category's own parameters and name, for "Use colours for Fabric".
  const [category, setCategory] = useState<{ name: string; own: string[] } | null>(null)
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setParams(null)
    api
      .get<{ data: { name?: string; own: string[]; effective: Parameter[] } }>(`/masters/item-categories/${categoryId}/parameters`)
      .then((r) => {
        if (!live) return
        setParams(r.data.effective)
        setCategory({ name: r.data.name ?? '', own: r.data.own ?? [] })
      })
      .catch(() => live && setParams([]))
    return () => {
      live = false
    }
  }, [categoryId, reload])

  /*
   * Switches Colour on for the category picked (the sub-category, else the
   * main one), as Item Categories does: its own parameters and Colour. Its
   * colours then come from the one list in Masters → Parameters.
   */
  const switchColourOn = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const all = await api.get<{ data: Array<{ id: string; code: string }> }>('/masters/parameters')
      const colour = all.data.find((p) => p.code === 'COLOUR')
      if (!colour) throw new Error('There is no Colour in Masters → Parameters.')
      const parameterIds = [...new Set([...(category?.own ?? []), colour.id])]
      await api.patch(`/masters/item-categories/${categoryId}/parameters`, { parameterIds })
      setReload((n) => n + 1)
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not switch colours on. Is the API running?')
    } finally {
      setBusy(false)
    }
  }

  if (locked) {
    return (
      <div className="form-readout min-h-[2.625rem] text-sm">
        Its colours and sizes are kept in its Variants window: the “variants” button beside it in the Items list.
      </div>
    )
  }
  if (params === null) return <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading its colours and sizes…</div>
  // A fabric or thread whose category has no colours set up yet.
  if (params.length === 0) {
    const name = category?.name || 'This category'
    return (
      <div className="border-border space-y-2 rounded-lg border p-3 text-sm">
        <p>
          {name} doesn&apos;t use colours yet. Colours come from the one list in Masters → Parameters; switch Colour on for {name} to pick from it
          here. Sizes are switched on in{' '}
          <Link href="/masters/item-categories?group=raw" className="text-primary hover:underline" target="_blank">
            Item Categories
          </Link>
          .
        </p>
        {can('masters', 'edit') && (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => void switchColourOn()} disabled={busy}>
            <Palette size={13} /> {busy ? 'Switching colours on…' : `Use colours for ${name}`}
          </button>
        )}
        {problem && (
          <p className="text-sm text-red-400" role="alert">
            {problem}
          </p>
        )}
      </div>
    )
  }

  const ticked: Ticked = value && typeof value === 'object' ? (value as Ticked) : {}
  const toggle = (parameterId: string, valueId: string) => {
    const list = ticked[parameterId] ?? []
    onChange({ ...ticked, [parameterId]: list.includes(valueId) ? list.filter((x) => x !== valueId) : [...list, valueId] })
  }
  const count = variantCount(ticked)
  const used = params.filter((p) => (ticked[p.id] ?? []).length > 0)
  const unused = params.filter((p) => !used.includes(p))
  const colourTicked = used.some((p) => p.code === 'COLOUR')

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      {typedColour && (
        <p className="text-sm">
          Saved with the colour <span className="font-medium">{typedColour}</span>, typed on the item.
          {colourTicked && <span className="text-muted-foreground"> Its variants take the colours ticked below instead, and the item keeps none of its own.</span>}
        </p>
      )}
      {params.map((p) => (
        <div key={p.id}>
          <p className="text-muted-foreground mb-1.5 text-xs font-semibold uppercase tracking-wide">{p.name}</p>
          {p.values.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No {p.name.toLowerCase()}s yet.{' '}
              <Link href="/masters/parameters" className="text-primary hover:underline" target="_blank">
                Add them in Masters → Parameters
              </Link>
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={p.name}>
              {p.values.map((v) => {
                const on = (ticked[p.id] ?? []).includes(v.id)
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(p.id, v.id)}
                    title={`${v.name} (${v.code})`}
                    className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                      on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                    }`}
                  >
                    {on && <Check size={12} className="text-primary" />}
                    {v.name}
                    <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ))}
      <p className="form-help">
        {count === 0 ? (
          <>Leave them all unticked for one item with no colours or sizes. They can be ticked later from the Items list.</>
        ) : (
          <>
            <span className="text-foreground font-medium">
              {used.map((p) => plural((ticked[p.id] ?? []).length, p.name)).join(' × ')} = {plural(count, 'variant')}
            </span>
            , each with its own code and stock, made when you save. The item itself holds no stock.
            {unused.length > 0 && <> Left unticked, {unused.map((p) => p.name.toLowerCase()).join(' and ')} can't be added to its variants later.</>}
          </>
        )}
      </p>
    </div>
  )
}

/* ---------------------------------------------------------------------------
 * An item that has variants already (2 Dec 2026, the owner: "give add colour
 * option in edit form"): the colours and sizes it has are ticked and fixed —
 * a variant is switched off in its Variants window, never unticked here — and
 * new ones are ticked, or added to the Parameter Master on the spot, and made
 * when the item is saved.
 * ------------------------------------------------------------------------- */

interface ParentVariant {
  id: string
  code: string
  isActive: boolean
  values: Record<string, Value>
}
interface ParentData {
  parent: { id: string; code: string; name: string }
  parameters: Parameter[]
  variants: ParentVariant[]
}
/** A value its variants carry: which of them carry it, and whether any of those is in use. */
interface Held {
  value: Value
  codes: string[]
  active: boolean
}

/** "a, b, c and 4 more" */
const named = (words: string[], n = PREVIEW_CODES) => (words.length > n ? `${words.slice(0, n).join(', ')} and ${words.length - n} more` : words.join(', '))

/**
 * What a parent's ticks come to. Its variants all go by the same parameters
 * (lib/variants), so only those take new values. What is sent makes exactly
 * the new ones: new colours alone go in every size its variants have (new
 * sizes alone, in every colour); new colours and new sizes together make
 * every combination not made yet, as the Variants window does. Nothing new
 * ticked sends nothing, so a plain Save makes nothing.
 */
function planOf(data: ParentData, added: Ticked) {
  const used = data.parameters.filter((p) => data.variants.some((v) => v.values[p.id]))
  const unused = data.parameters.filter((p) => !used.includes(p))
  const held = new Map<string, Map<string, Held>>(used.map((p) => [p.id, new Map()]))
  for (const v of data.variants)
    for (const p of used) {
      const val = v.values[p.id]
      if (!val) continue
      const h = held.get(p.id)!.get(val.id) ?? { value: val, codes: [], active: false }
      h.codes.push(v.code)
      h.active = h.active || v.isActive
      held.get(p.id)!.set(val.id, h)
    }
  // A value switched off in the Parameter Master stays on the variants that have it, but makes no new ones.
  const isOn = (p: Parameter, id: string) => p.values.some((x) => x.id === id)
  const newTicks: Ticked = Object.fromEntries(used.map((p) => [p.id, (added[p.id] ?? []).filter((id) => !held.get(p.id)!.has(id) && isOn(p, id))]))
  const changed = used.filter((p) => newTicks[p.id].length)
  const send: Ticked | null = changed.length
    ? Object.fromEntries(
        used.map((p) => [
          p.id,
          changed.length === 1 && changed[0] === p ? newTicks[p.id] : [...held.get(p.id)!.keys(), ...newTicks[p.id]].filter((id) => isOn(p, id)),
        ]),
      )
    : null
  const made = new Set(data.variants.map((v) => valuesKey(v.values, used)))
  const toMake = send ? freshVariants(data.parent.code, used, send, made) : []
  // New ones ticked, and a parameter with nothing to go with them: every value its variants have is switched off.
  const short = send ? (used.find((p) => !send[p.id].length) ?? null) : null
  return { used, unused, held, newTicks, send, toMake, short }
}

export function ParentVariantPicker({ itemId, onChange }: { itemId: string; onChange: (v: Ticked | '') => void }) {
  const [data, setData] = useState<ParentData | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // New values ticked here, by parameter; the ones its variants have are never in it.
  const [added, setAdded] = useState<Ticked>({})
  // The parameter whose "New colour" box is open.
  const [adding, setAdding] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [windowOpen, setWindowOpen] = useState(false)
  const newButtons = useRef(new Map<string, HTMLButtonElement | null>())
  const mayAdd = can('masters', 'create')

  useEffect(() => {
    let live = true
    api
      .get<{ data: ParentData }>(`/masters/items/${itemId}/variants`)
      .then((r) => {
        if (!live) return
        setData(r.data)
        setProblem(null)
      })
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load its colours and sizes. Is the API running?')))
    return () => {
      live = false
    }
  }, [itemId, reload])

  const plan = useMemo(() => (data ? planOf(data, added) : null), [data, added])

  // The form holds what is sent with the item: nothing until a new colour or size is ticked.
  const tell = useRef(onChange)
  useEffect(() => {
    tell.current = onChange
  })
  const sent = useRef('""')
  useEffect(() => {
    const next = plan?.send ?? ''
    const json = JSON.stringify(next)
    if (json === sent.current) return
    sent.current = json
    tell.current(next)
  }, [plan])

  if (!data || !plan) {
    return problem ? (
      <div className="form-readout min-h-[2.625rem] text-sm text-red-400" role="alert">
        {problem}
      </div>
    ) : (
      <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading its colours and sizes…</div>
    )
  }
  const { used, unused, held, newTicks, toMake, short } = plan
  const usedNames = used.map((p) => p.name.toLowerCase())
  const focusNew = (pid: string) => requestAnimationFrame(() => newButtons.current.get(pid)?.focus())

  const toggle = (p: Parameter, id: string) => {
    if (held.get(p.id)?.has(id)) return
    setAdded((a) => {
      const list = a[p.id] ?? []
      return { ...a, [p.id]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] }
    })
  }
  // A value just added to the Parameter Master: listed, and ticked.
  const addedValue = (p: Parameter, v: Value) => {
    setData((d) => d && { ...d, parameters: d.parameters.map((x) => (x.id === p.id && !x.values.some((y) => y.id === v.id) ? { ...x, values: [...x.values, v] } : x)) })
    setAdded((a) => ({ ...a, [p.id]: [...(a[p.id] ?? []).filter((x) => x !== v.id), v.id] }))
    setAdding(null)
    focusNew(p.id)
  }

  const variantsWindow = windowOpen && (
    <ItemVariantsDialog
      item={{ id: itemId }}
      onClose={() => {
        setWindowOpen(false)
        // Switched off or on, or made there: shown as it is now.
        setReload((n) => n + 1)
      }}
      onSaved={() => undefined}
    />
  )
  const windowLink = (
    <p className="text-muted-foreground text-xs">
      <button type="button" className="text-primary hover:underline" onClick={() => setWindowOpen(true)}>
        Open its Variants window
      </button>{' '}
      to switch a variant off or on.
    </p>
  )

  // Its variants carry no parameter its category still has switched on: nothing to add here.
  if (!used.length) {
    return (
      <div className="form-readout min-h-[2.625rem] flex-wrap gap-x-1 text-sm">
        Its colours and sizes are kept in its Variants window. {windowLink}
        {variantsWindow}
      </div>
    )
  }

  const has = data.variants.map((v) => `${used.map((p) => v.values[p.id]?.name ?? '—').join(' · ')}${v.isActive ? '' : ' (switched off)'}`)

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      {used.map((p) => {
        const mine = held.get(p.id)!
        // Its values as the master lists them, then any its variants have that are switched off there.
        const chips = [...p.values, ...[...mine.values()].map((h) => h.value).filter((v) => !p.values.some((x) => x.id === v.id))]
        const word = p.name.toLowerCase()
        return (
          <div key={p.id}>
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">{p.name}</p>
              {mayAdd && adding !== p.id && (
                <button
                  ref={(el) => {
                    newButtons.current.set(p.id, el)
                  }}
                  type="button"
                  className="btn-ghost text-primary h-6 gap-1 px-1.5 py-0 text-xs"
                  onClick={() => setAdding(p.id)}
                  title={`Add a ${word} to Masters → Parameters and tick it here`}
                >
                  <Plus size={12} /> New {word}
                </button>
              )}
            </div>
            {adding === p.id && (
              <NewValueBox
                parameter={p}
                onAdded={(v) => addedValue(p, v)}
                onCancel={() => {
                  setAdding(null)
                  focusNew(p.id)
                }}
              />
            )}
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={p.name}>
              {chips.map((v) => {
                const h = mine.get(v.id)
                const on = Boolean(h) || newTicks[p.id].includes(v.id)
                const many = (h?.codes.length ?? 0) > 1
                const title = h
                  ? `${named(h.codes, 3)} ${many ? 'exist' : 'exists'}${h.active ? '' : ' (switched off)'} — switch ${many ? 'them' : 'it'} ${h.active ? 'off' : 'on'} in its Variants window`
                  : `${v.name} (${v.code})`
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={on}
                    aria-disabled={h ? true : undefined}
                    // Fixed ones are passed over by Tab: the line below names them.
                    tabIndex={h ? -1 : undefined}
                    onClick={() => toggle(p, v.id)}
                    title={title}
                    className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                      on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                    } ${h ? 'cursor-default' : ''}`}
                  >
                    {on && <Check size={12} className="text-primary" />}
                    {v.name}
                    <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                  </button>
                )
              })}
              {chips.length === 0 && <p className="text-muted-foreground text-sm">No {word}s in Masters → Parameters yet.</p>}
            </div>
          </div>
        )
      })}

      {unused.map((p) => (
        <div key={p.id} aria-disabled="true">
          <p className="text-muted-foreground mb-1 text-xs font-semibold uppercase tracking-wide opacity-60">{p.name} · not used</p>
          <p className="text-muted-foreground text-sm">
            Its variants are by {usedNames.join(' and ')} only; {p.name.toLowerCase()}s can&apos;t be added to them.
          </p>
        </div>
      ))}

      <div className="border-border/70 space-y-1.5 border-t pt-3">
        <p className="form-help mt-0">
          <span className="text-foreground font-medium">Has {data.variants.length}:</span> {named(has)}.{' '}
          {toMake.length > 0 ? (
            <>
              <span className="text-foreground font-medium">Will make {toMake.length} new:</span>{' '}
              {toMake.slice(0, PREVIEW_CODES).map((f, i) => (
                <span key={f.code} title={f.words}>
                  {i > 0 && ', '}
                  <span className="text-primary font-mono">{f.code}</span>
                </span>
              ))}
              {toMake.length > PREVIEW_CODES && <> and {toMake.length - PREVIEW_CODES} more</>}. Made when you save, each with its own code and stock.
            </>
          ) : (
            <>Tick a {usedNames.join(' or ')} it doesn&apos;t have yet to add it.</>
          )}
        </p>
        {short && (
          <p className="flex items-center gap-1.5 text-xs text-red-400" role="alert">
            <AlertCircle size={13} className="shrink-0" /> Tick a new {short.name.toLowerCase()} as well: the {short.name.toLowerCase()}s its variants have are
            switched off in Masters → Parameters.
          </p>
        )}
        {windowLink}
      </div>
      {variantsWindow}
    </div>
  )
}

/**
 * A new colour or size, added to the Parameter Master from the item form: a
 * name, and a short code made from it when none is typed (the server's
 * nextValueCode). Enter in the code box adds it; Esc closes the box.
 */
function NewValueBox({ parameter, onAdded, onCancel }: { parameter: Parameter; onAdded: (v: Value) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const word = parameter.name.toLowerCase()
  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const add = async () => {
    if (busy) return
    const typed = name.trim().replace(/\s+/g, ' ')
    if (!typed) {
      setProblem(`Type the new ${word}'s name.`)
      nameRef.current?.focus()
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const r = await api.post<{ data: Value }>('/masters/parameter-values', { parameterId: parameter.id, name: typed, ...(code.trim() ? { code: code.trim() } : {}) })
      onAdded({ id: r.data.id, name: r.data.name, code: r.data.code })
    } catch (err) {
      // "Colour has Teal (TEA) already." — the server's words, beside the box.
      setProblem(apiErrorMessage(err, `Could not add the ${word}. Is the API running?`))
      setBusy(false)
    }
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement>, last: boolean) => {
    if (e.key === 'Escape') {
      // This box only, not the form.
      e.preventDefault()
      onCancel()
    } else if (last && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      void add()
    }
  }

  return (
    <div className="border-border mb-2 rounded-lg border p-2.5" role="group" aria-label={`New ${word}`}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[10rem] flex-[2]">
          <span className="text-muted-foreground mb-1 block text-xs">New {word}</span>
          <input
            ref={nameRef}
            className="form-input h-9"
            value={name}
            maxLength={50}
            placeholder={`e.g. ${word === 'size' ? 'XL' : 'Teal'}`}
            onChange={(e) => {
              setName(e.target.value)
              setProblem(null)
            }}
            onKeyDown={(e) => keys(e, false)}
          />
        </label>
        <label className="min-w-[8rem] flex-1">
          <span className="text-muted-foreground mb-1 block text-xs">Short code (optional)</span>
          <input
            className="form-input h-9 font-mono uppercase placeholder:font-sans placeholder:normal-case"
            value={code}
            maxLength={12}
            placeholder="From the name"
            data-enter-own
            onChange={(e) => {
              setCode(e.target.value)
              setProblem(null)
            }}
            onKeyDown={(e) => keys(e, true)}
          />
        </label>
        <button type="button" className="btn-primary h-9 px-3 text-xs" aria-busy={busy} onClick={() => void add()}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add
        </button>
        <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      <p className="form-help">
        Added to Masters → Parameters for every item, and ticked here. The short code goes into the variant&apos;s code; left empty, one is made from the
        name.
      </p>
      {problem && (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-red-400" role="alert">
          <AlertCircle size={13} className="shrink-0" /> {problem}
        </p>
      )}
    </div>
  )
}
