'use client'

import { Loader2 } from 'lucide-react'
import { can } from '@/lib/api'
import { ValuePicker } from '@/components/masters/VariantMatrix'
import type { Parameter, Value } from '@/components/masters/variantCombos'

/** An item made in colours and sizes, as GET /masters/items/:id/variants answers. */
export interface GroupInfo {
  parameters: Parameter[]
  variants: Array<{ id: string; code: string; isActive: boolean; values: Record<string, { id: string; name: string; code?: string }> }>
}

/** The parameters an item is made in: those its variants have a value of; with none yet, its category's. */
export const usedParameters = (info: GroupInfo) => {
  const used = info.parameters.filter((p) => info.variants.some((v) => v.values[p.id]))
  return used.length ? used : info.parameters
}

/**
 * The colours and sizes of an item, picked inside its row of a purchase
 * order or enquiry (7 Dec 2026, the owner: no popup). Each parameter is the
 * Item form's own picker: tags in the box, a list to search and tick, and
 * "+ New colour" at its foot, which adds the value to Masters → Parameters
 * inline. The row's lines follow what is ticked.
 */
export function VariantGroupPicker({
  info,
  picked,
  onChange,
  onValueAdded,
  busy,
  problem,
}: {
  info: GroupInfo | undefined
  picked: Record<string, string[]>
  onChange: (next: Record<string, string[]>) => void
  onValueAdded: (parameterId: string, v: Value) => void
  busy: boolean
  problem: string | null
}) {
  if (!info) {
    return (
      <p className="text-muted-foreground mt-1.5 flex items-center gap-1.5 text-[11px]">
        <Loader2 size={12} className="animate-spin" /> Loading its colours and sizes…
      </p>
    )
  }
  const params = usedParameters(info)
  const madeWith = (p: Parameter, id: string) => info.variants.some((v) => v.isActive && v.values[p.id]?.id === id)
  // The master's values, then any the item's variants hold that the master has switched off.
  const valuesOf = (p: Parameter): Value[] => {
    const out = [...p.values]
    for (const v of info.variants) {
      const val = v.values[p.id]
      if (val && !out.some((x) => x.id === val.id)) out.push({ id: val.id, name: val.name, code: val.code ?? '' })
    }
    return out
  }
  const waiting = params.length > 1 && params.some((p) => (picked[p.id] ?? []).length) && params.find((p) => !(picked[p.id] ?? []).length)

  return (
    <div className="mt-1.5 space-y-1.5 text-xs">
      {params.map((p) => (
        <ValuePicker
          key={p.id}
          parameter={p}
          values={valuesOf(p)}
          isTicked={(id) => (picked[p.id] ?? []).includes(id)}
          isMade={(id) => madeWith(p, id)}
          onToggle={(id) => {
            const now = picked[p.id] ?? []
            onChange({ ...picked, [p.id]: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] })
          }}
          readOnly={busy}
          mayAdd={can('masters', 'create')}
          onAdded={(v) => onValueAdded(p.id, v)}
        />
      ))}
      {busy && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
          <Loader2 size={12} className="animate-spin" /> Adding it to the item…
        </p>
      )}
      {waiting && <p className="text-muted-foreground text-[11px]">Pick its {waiting.name.toLowerCase()} too: each line is one {params.map((p) => p.name.toLowerCase()).join(' and ')}.</p>}
      {problem && <p className="warn-text text-[11px]">{problem}</p>}
    </div>
  )
}
