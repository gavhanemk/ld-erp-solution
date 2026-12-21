'use client'

import { useState } from 'react'
import { Info, Plus } from 'lucide-react'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { NewValueBox, VariantMatrix } from '@/components/masters/VariantMatrix'
import { comboKey, NO_CHANGES, valuesOf, withoutValueName, type HeldVariant, type Parameter, type Value, type VariantChanges } from '@/components/masters/variantCombos'

/**
 * Colours for an item that has stock, orders or documents of its own (21 Dec
 * 2026, the owner: FAB-COT-003 "already has stock entries of its own" and
 * could not be given colours). It stays just as it is — its code, stock,
 * stickers and documents — as one colour of a new item: the colour picked
 * here as its own. The colours ticked on the grid are made beside it, under
 * the new item, on Save (lib/itemMaster adoptAsColour). Sent as `adopt` with
 * the cells in `add`.
 */
export function VariantAdopt({
  code,
  name,
  why,
  parameters,
  value,
  onChange,
  mayAddValues,
}: {
  /** The item's code: it keeps it. */
  code: string
  /** Its name as typed on the form: the new item's, less its colour. */
  name: string
  /** What it has of its own, in the server's words ("FAB-COT-003 already has stock entries of its own"). */
  why: string
  /** Its category's colours and sizes. */
  parameters: Parameter[]
  value: VariantChanges
  onChange: (next: VariantChanges) => void
  mayAddValues: boolean
}) {
  // Values added to the Parameter Master from the boxes here, by parameter.
  const [extra, setExtra] = useState<Record<string, Value[]>>({})
  const [adding, setAdding] = useState<string | null>(null)
  const adopt = value.adopt ?? {}
  const lists = parameters.map((p) => ({ ...p, values: valuesOf(p, [], extra[p.id]) }))
  // The parameters its own colour (and size) is picked in: the grid goes by the same ones.
  const picked = lists.filter((p) => p.values.some((v) => v.id === adopt[p.id]))
  const own = Object.fromEntries(picked.map((p) => [p.id, p.values.find((v) => v.id === adopt[p.id])!]))
  const newName = picked.reduce((n, p) => withoutValueName(n, own[p.id].name), name.trim())
  const self: HeldVariant = { id: `self-${code}`, code, isActive: true, values: own }

  const pick = (p: Parameter, id: string) => {
    const next = { ...adopt }
    if (id) next[p.id] = id
    else delete next[p.id]
    const shape = (o: Record<string, string>) => parameters.filter((x) => o[x.id]).map((x) => x.id).join('+')
    // The same shape: the cells ticked stay, less the one it is now. Another shape: they no longer fit the grid.
    const used = parameters.filter((x) => next[x.id])
    const add = shape(next) === shape(adopt) ? value.add.filter((c) => comboKey(c, used) !== comboKey(next, used)) : []
    onChange({ ...NO_CHANGES, add, ...(Object.keys(next).length ? { adopt: next } : {}) })
  }

  const has = why.split(/, so it can't|\. /)[0]
  return (
    <div className="space-y-3">
      <div className="border-border bg-primary/5 flex gap-2 rounded-lg border p-3 text-sm">
        <Info size={15} className="text-primary mt-0.5 shrink-0" />
        <p>
          {has}, so it stays just as it is. Pick its own colour: it becomes that colour of a new item,{' '}
          <span className="font-medium">{picked.length ? newName : 'named after it'}</span>, and the colours you tick are added beside it. Its stock,
          stickers and documents stay on {code}.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {lists.map((p) => {
          const word = p.name.toLowerCase()
          const id = `adopt-${p.id}`
          return (
            <div key={p.id}>
              <label className="form-label" htmlFor={id}>
                {p.name} of {code} itself
              </label>
              <SmartSelect id={id} className="form-input" value={adopt[p.id] ?? ''} onChange={(e) => pick(p, e.target.value)}>
                <option value="">Not set</option>
                {p.values.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </SmartSelect>
              {mayAddValues && adding !== p.id && (
                <button type="button" className="text-primary mt-1 inline-flex items-center gap-1 text-xs hover:underline" onClick={() => setAdding(p.id)}>
                  <Plus size={12} /> New {word}
                </button>
              )}
              {adding === p.id && (
                <div className="mt-2">
                  <NewValueBox
                    parameter={p}
                    note="Added to Masters → Parameters for every item, and picked here."
                    onCancel={() => setAdding(null)}
                    onAdded={(v) => {
                      setExtra((x) => ({ ...x, [p.id]: [...(x[p.id] ?? []).filter((y) => y.id !== v.id), v] }))
                      setAdding(null)
                      pick(p, v.id)
                    }}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
      {picked.length ? (
        <VariantMatrix
          // A fresh grid for each colour picked as its own: it shows in its cell, as made.
          key={JSON.stringify(adopt)}
          parentCode={null}
          parameters={picked}
          variants={[self]}
          // Its own cell is fixed: it is never switched off from here.
          value={{ ...value, off: [], on: [] }}
          onChange={(next) => onChange({ ...next, off: [], on: [], adopt })}
          mayAddValues={mayAddValues}
          heldFixed
        />
      ) : (
        <p className="text-muted-foreground text-sm">Pick its own colour first, then tick the colours to add beside it.</p>
      )}
    </div>
  )
}
