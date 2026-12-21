'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Palette, Ruler } from 'lucide-react'
import { api, apiErrorMessage, can, currentUser } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { ItemVariantsDialog } from '@/components/masters/ItemVariantsDialog'
import { VariantAdopt } from '@/components/masters/VariantAdopt'
import { VariantExtend } from '@/components/masters/VariantExtend'
import { VariantMatrix } from '@/components/masters/VariantMatrix'
import { changesIn, extendedShape, hasChanges, NO_CHANGES, type HeldVariant, type Parameter, type VariantChanges } from '@/components/masters/variantCombos'

/**
 * An item's colours and sizes, ticked on its own form (1 Dec 2026), as a
 * colour × size matrix since 2 Dec 2026 (VariantMatrix): the values its
 * category comes in, from the Parameter Master. Saving the item makes one
 * variant for each cell ticked — exactly those (lib/variants on the server) —
 * so nothing more has to be done after Save. Leaving them all unticked makes
 * one plain item; its colours and sizes can still be ticked later, on its
 * Edit (the same panel) or from the Items list.
 *
 * The value is the cells ticked, [{ parameterId: valueId, … }, …], sent with
 * the item as `variantCombinations`.
 *
 * An item with variants already shows ParentVariantPicker (below) instead
 * (2 Dec 2026): the cells it has, ticked and fixed, and new ones to add.
 */

/** Fabric and thread are bought by colour, never by size: they are not offered sizes. */
const byColourOnly = (name: string) => /fabric|thread/i.test(name)

/**
 * Switches Colour or Size on for a category from the item form (Colour 1 Dec
 * 2026; Size 21 Dec 2026, the owner: "Use sizes for Labels & Tags"), as Item
 * Categories does: what the category shows now, and the one added. Its values
 * then come from the one list in Masters → Parameters.
 */
async function switchParameterOn(categoryId: string, code: 'COLOUR' | 'SIZE', now: { own: string[]; shown: string[] }) {
  const all = await api.get<{ data: Array<{ id: string; code: string }> }>('/masters/parameters')
  const p = all.data.find((x) => x.code === code)
  if (!p) throw new Error(`There is no ${code === 'SIZE' ? 'Size' : 'Colour'} in Masters → Parameters.`)
  const parameterIds = [...new Set([...now.own, ...now.shown, p.id])]
  await api.patch(`/masters/item-categories/${categoryId}/parameters`, { parameterIds })
}

/**
 * Under the colours and sizes: the one a category lacks, offered (21 Dec 2026)
 * — sizes for Labels & Tags, colours for a category set up by size alone.
 * Fabric and thread are offered no sizes. Nothing shown without Masters → edit.
 */
function ParameterOffer({
  categoryId,
  name,
  own,
  shown,
  onSwitched,
}: {
  categoryId: string
  name: string
  own: string[]
  shown: Parameter[]
  onSwitched: () => void
}) {
  const [busy, setBusy] = useState<'COLOUR' | 'SIZE' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  if (!categoryId || !can('masters', 'edit')) return null
  const lacks = (['SIZE', 'COLOUR'] as const).filter((c) => !shown.some((p) => p.code === c) && !(c === 'SIZE' && byColourOnly(name)))
  if (!lacks.length) return null
  const go = async (code: 'COLOUR' | 'SIZE') => {
    setBusy(code)
    setProblem(null)
    try {
      await switchParameterOn(categoryId, code, { own, shown: shown.map((p) => p.id) })
      onSwitched()
    } catch (err) {
      setProblem(apiErrorMessage(err, `Could not switch ${code === 'SIZE' ? 'sizes' : 'colours'} on. Is the API running?`))
    } finally {
      setBusy(null)
    }
  }
  const words = lacks.map((c) => (c === 'SIZE' ? 'sizes' : 'colours')).join(' or ')
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs">
      <span>
        {name || 'This category'} has no {words} switched on.
      </span>
      {lacks.map((c) => (
        <button key={c} type="button" className="text-primary inline-flex items-center gap-1 font-medium hover:underline" onClick={() => void go(c)} disabled={busy !== null}>
          {c === 'SIZE' ? <Ruler size={12} /> : <Palette size={12} />}
          {busy === c ? `Switching ${c === 'SIZE' ? 'sizes' : 'colours'} on…` : `Use ${c === 'SIZE' ? 'sizes' : 'colours'} for ${name || 'this category'}`}
        </button>
      ))}
      {problem && (
        <span className="text-red-400" role="alert">
          {problem}
        </span>
      )}
    </div>
  )
}

export function VariantPicker({
  categoryId,
  value,
  onChange,
  locked,
  typedColour,
  code,
  itemId,
  itemName = '',
}: {
  /** The sub-category picked, or the main category when it has none. */
  categoryId: string
  value: unknown
  onChange: (v: VariantChanges | '') => void
  /** An item with variants, or a variant: its colours and sizes are kept in its Variants window instead. */
  locked: boolean
  /** A saved item's colour typed on it before colours were ticked, shown read-only. */
  typedColour?: string
  /** A saved item's code, for the preview of its variants' codes; none for a new item. */
  code?: string
  /** A saved item's id: one with stock of its own is kept as one of its colours (VariantAdopt). */
  itemId?: string
  /** Its name as typed, for the new item's name. */
  itemName?: string
}) {
  const [params, setParams] = useState<Parameter[] | null>(null)
  // The category's own parameters and name, for "Use colours for Fabric".
  const [category, setCategory] = useState<{ name: string; own: string[] } | null>(null)
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // A saved item: whether it can take colours as it is, or has stock of its own and stays as one of them.
  const [check, setCheck] = useState<{ ok: boolean; why?: string } | null>(itemId && !locked ? null : { ok: true })

  useEffect(() => {
    if (!itemId || locked) return
    let live = true
    api
      .get<{ data: { ok: boolean; why?: string } }>(`/masters/items/${itemId}/parent-check`, { fresh: true })
      .then((r) => live && setCheck(r.data))
      // Not known: the plain grid, and Save says why if it is refused.
      .catch(() => live && setCheck({ ok: true }))
    return () => {
      live = false
    }
  }, [itemId, locked])

  useEffect(() => {
    let live = true
    setParams(null)
    api
      .get<{ data: { name?: string; own: string[]; effective: Parameter[] } }>(`/masters/item-categories/${categoryId}/parameters`, { fresh: true })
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
  const switchOn = async (code: 'COLOUR' | 'SIZE') => {
    setBusy(true)
    setProblem(null)
    try {
      await switchParameterOn(categoryId, code, { own: category?.own ?? [], shown: (params ?? []).map((p) => p.id) })
      // A new shape for the grid: nothing ticked for the old one is kept.
      onChange('')
      setReload((n) => n + 1)
    } catch (err) {
      setProblem(err instanceof Error ? err.message : `Could not switch ${code === 'SIZE' ? 'sizes' : 'colours'} on. Is the API running?`)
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
  if (params === null || check === null) return <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading its colours and sizes…</div>
  // A fabric or thread whose category has no colours set up yet.
  if (params.length === 0) {
    const name = category?.name || 'This category'
    return (
      <div className="border-border space-y-2 rounded-lg border p-3 text-sm">
        <p>
          {name} doesn&apos;t use {byColourOnly(name) ? 'colours' : 'colours or sizes'} yet. They come from the one list in Masters → Parameters;
          switch them on for {name} to pick from it here, or in{' '}
          <Link href="/masters/item-categories?group=raw" className="text-primary hover:underline" target="_blank">
            Item Categories
          </Link>
          .
        </p>
        {can('masters', 'edit') && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => void switchOn('COLOUR')} disabled={busy}>
              <Palette size={13} /> {busy ? 'Switching on…' : `Use colours for ${name}`}
            </button>
            {!byColourOnly(name) && (
              <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => void switchOn('SIZE')} disabled={busy}>
                <Ruler size={13} /> {busy ? 'Switching on…' : `Use sizes for ${name}`}
              </button>
            )}
          </div>
        )}
        {problem && (
          <p className="text-sm text-red-400" role="alert">
            {problem}
          </p>
        )}
      </div>
    )
  }

  const changes = changesIn(value)
  if (!check.ok && code) {
    return (
      <VariantAdopt
        code={code}
        name={itemName}
        why={check.why ?? `${code} has stock of its own`}
        parameters={params}
        value={changes}
        onChange={(next) => onChange(hasChanges(next) ? next : '')}
        mayAddValues={can('masters', 'create')}
      />
    )
  }
  return (
    <div className="space-y-2">
      {typedColour && (
        <p className="text-sm">
          Saved with the colour <span className="font-medium">{typedColour}</span>, typed on the item.
          {changes.add.length > 0 && params.some((p) => p.code === 'COLOUR') && (
            <span className="text-muted-foreground"> Its variants take the colours ticked below instead, and the item keeps none of its own.</span>
          )}
        </p>
      )}
      <VariantMatrix
        parentCode={code || null}
        parameters={params}
        variants={[]}
        value={changes}
        onChange={(next) => onChange(hasChanges(next) ? next : '')}
        mayAddValues={can('masters', 'create')}
      />
      <ParameterOffer
        categoryId={categoryId}
        name={category?.name ?? ''}
        own={category?.own ?? []}
        shown={params}
        onSwitched={() => {
          // A new shape for the grid: nothing ticked for the old one is kept.
          onChange('')
          setReload((n) => n + 1)
        }}
      />
    </div>
  )
}

/* ---------------------------------------------------------------------------
 * An item that has variants already (2 Dec 2026, the owner: "give add colour
 * option in edit form"): the cells it has are ticked and fixed — a variant is
 * switched off in its Variants window, never unticked here — and new ones are
 * ticked, or their colour or size added to the Parameter Master on the spot,
 * and made when the item is saved.
 * ------------------------------------------------------------------------- */

interface ParentData {
  parent: { id: string; code: string; name: string }
  parameters: Parameter[]
  variants: HeldVariant[]
}

export function ParentVariantPicker({
  itemId,
  value,
  onChange,
  categoryId = '',
}: {
  itemId: string
  value: unknown
  onChange: (v: VariantChanges | '') => void
  /** Its category, to offer the sizes (or colours) it lacks (21 Dec 2026). */
  categoryId?: string
}) {
  // The category's name and own parameters, for the offer under the grid.
  const [category, setCategory] = useState<{ name: string; own: string[] } | null>(null)
  useEffect(() => {
    if (!categoryId) return
    let live = true
    api
      .get<{ data: { name?: string; own: string[] } }>(`/masters/item-categories/${categoryId}/parameters`, { fresh: true })
      .then((r) => live && setCategory({ name: r.data.name ?? '', own: r.data.own ?? [] }))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [categoryId])
  const [data, setData] = useState<ParentData | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [windowOpen, setWindowOpen] = useState(false)

  useEffect(() => {
    let live = true
    // Read as it is now, never from the browser's cache: variants made a moment ago are listed.
    api
      .get<{ data: ParentData }>(`/masters/items/${itemId}/variants`, { fresh: true })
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

  if (!data) {
    return problem ? (
      <div className="form-readout min-h-[2.625rem] text-sm text-red-400" role="alert">
        {problem}
      </div>
    ) : (
      <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading its colours and sizes…</div>
    )
  }
  /*
   * Its variants all go by the same parameters (lib/variants): those take new
   * values, and one its category has that they were made without is added once
   * the value they are is picked (2 Dec 2026: BUT-001 by size only, then colours).
   */
  const changes = changesIn(value)
  const extend = changes.extend ?? {}
  const shape = extendedShape(data.parent.code, data.parameters, data.variants, extend)
  const used = shape.goBy
  const unused = data.parameters.filter((p) => !data.variants.some((v) => v.values[p.id]))

  const mayDelete = can('masters', 'delete') && isAdminRole(currentUser()?.role)
  /** Deletes one of its variants for good; resolves to why it was refused, or null. Read again after. */
  const deleteVariant = async (v: HeldVariant) => {
    try {
      await api.delete(`/masters/items/${itemId}/variants/${v.id}`)
      setReload((n) => n + 1)
      return null
    } catch (err) {
      return apiErrorMessage(err, 'That variant could not be deleted.')
    }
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
      to see their stock.
    </p>
  )

  // Its variants carry no parameter its category still has switched on: nothing to add here.
  if (!used.length && !unused.length) {
    return (
      <div className="form-readout min-h-[2.625rem] flex-wrap gap-x-1 text-sm">
        Its colours and sizes are kept in its Variants window. {windowLink}
        {variantsWindow}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <VariantExtend
        unused={unused}
        variants={data.variants}
        extended={shape.variants}
        value={extend}
        readOnly={!can('masters', 'create')}
        onChange={(next) => {
          // A new shape for the grid: cells ticked for the old one no longer fit it.
          const c = { ...NO_CHANGES, off: changes.off, on: changes.on, ...(Object.keys(next).length ? { extend: next } : {}) }
          onChange(hasChanges(c) ? c : '')
        }}
      />
      {used.length > 0 && (
        <VariantMatrix
          // A fresh grid after the Variants window (what was made or switched there shows), and for each value picked above.
          key={`${reload}-${JSON.stringify(extend)}`}
          parentCode={data.parent.code}
          parameters={used}
          variants={shape.variants}
          value={changes}
          onChange={(next) => onChange(hasChanges(next) ? next : '')}
          mayAddValues={can('masters', 'create')}
          // Admin only (3 Dec 2026): a variant of this item deleted for good, if never used; the master's colours and sizes stay.
          onDelete={mayDelete ? deleteVariant : undefined}
        />
      )}
      <div className="px-1">{windowLink}</div>
      {category && (
        <ParameterOffer
          categoryId={categoryId}
          name={category.name}
          own={category.own}
          shown={data.parameters}
          onSwitched={() => {
            onChange('')
            setReload((n) => n + 1)
          }}
        />
      )}
      {variantsWindow}
    </div>
  )
}
