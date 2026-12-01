'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { api } from '@/lib/api'

/**
 * A new item's colours and sizes, ticked on its own form (1 Dec 2026): the
 * values its category comes in, from the Parameter Master. Saving the item
 * makes one variant for each combination (lib/variants on the server), so
 * nothing more has to be done after Save. Leaving them all unticked makes one
 * plain item; its colours and sizes can still be ticked later from the
 * Items list.
 *
 * The value is { parameterId: [valueId, …] }, sent with the item as
 * `variantValues`.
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
  editing,
}: {
  /** The sub-category picked, or the main category when it has none. */
  categoryId: string
  value: unknown
  onChange: (v: Ticked) => void
  /** An item already saved: its variants are kept in its Variants window instead. */
  editing: boolean
}) {
  const [params, setParams] = useState<Parameter[] | null>(null)

  useEffect(() => {
    let live = true
    setParams(null)
    api
      .get<{ data: { effective: Parameter[] } }>(`/masters/item-categories/${categoryId}/parameters`)
      .then((r) => live && setParams(r.data.effective))
      .catch(() => live && setParams([]))
    return () => {
      live = false
    }
  }, [categoryId])

  if (editing) {
    return (
      <div className="form-readout min-h-[2.625rem] text-sm">
        Its colours and sizes are kept in its Variants window: the “variants” button beside it in the Items list.
      </div>
    )
  }
  if (params === null) return <div className="form-readout text-muted-foreground min-h-[2.625rem] text-sm">Loading its colours and sizes…</div>
  // A fabric or thread whose category has no colours set up yet.
  if (params.length === 0) {
    return (
      <div className="form-readout min-h-[2.625rem] flex-wrap text-sm">
        No colours are set up for this category yet.{' '}
        <Link href="/masters/item-categories?group=raw" className="text-primary hover:underline" target="_blank">
          Choose Colour for it on Item Categories
        </Link>
        , then pick its colours here.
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

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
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
