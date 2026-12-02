'use client'

import { Plus, X } from 'lucide-react'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { named, PREVIEW_CODES, type HeldVariant, type Parameter } from '@/components/masters/variantCombos'

/**
 * A colour or size added to an item whose variants were made without it (2
 * Dec 2026, the owner: BUT-001 was made by size only — 14L and 18L — and then
 * needed colours too). Its category has the parameter, its variants don't: this
 * asks which value the variants made so far are (White), and on Save each is
 * given it — BUT-001/14L becomes BUT-001/WH-14L, keeping its stock and history —
 * so the colour × size matrix opens with them in the White row and other
 * colours can be ticked beside them. One for the Variants window and Edit Item.
 */
export function VariantExtend({
  unused,
  variants,
  extended,
  value,
  onChange,
  readOnly = false,
  madeWhen = 'when you save',
}: {
  /** The parameters its category has that its variants have none of. */
  unused: Parameter[]
  /** Its variants as they are now. */
  variants: HeldVariant[]
  /** The same variants as they will be with the value picked (codes made again). */
  extended: HeldVariant[]
  /** The value picked for each parameter, { parameterId: valueId }. */
  value: Record<string, string>
  onChange: (next: Record<string, string>) => void
  readOnly?: boolean
  madeWhen?: string
}) {
  if (!unused.length || !variants.length) return null
  const n = variants.length
  const them = n === 1 ? 'it' : 'them'
  const renamed = variants
    .map((v) => ({ from: v.code, to: extended.find((x) => x.id === v.id)?.code ?? v.code }))
    .filter((r) => r.from !== r.to)
  return (
    <div className="space-y-2">
      {unused.map((p) => {
        const word = p.name.toLowerCase()
        const picked = value[p.id] ?? ''
        if (!picked) {
          return (
            <div key={p.id} className="border-border space-y-2 rounded-lg border border-dashed p-3 text-sm">
              <p>
                Its {n} {n === 1 ? 'variant has' : 'variants have'} no {word} yet. To add {word}s, first pick the {word} {n === 1 ? 'it is' : 'they are'}:
                {' '}{them} keep{n === 1 ? 's' : ''} {n === 1 ? 'its' : 'their'} stock and history, and new {word}s can then be ticked beside {them}.
              </p>
              {!readOnly && (
                <div className="flex flex-wrap items-center gap-2">
                  <Plus size={14} className="text-primary shrink-0" />
                  <SmartSelect
                    className="form-input h-9 w-56 px-2 py-0 text-sm"
                    aria-label={`The ${word} its variants are`}
                    value=""
                    onChange={(e) => e.target.value && onChange({ ...value, [p.id]: e.target.value })}
                  >
                    <option value="">Add {word} — {n === 1 ? 'it is' : 'they are'}…</option>
                    {p.values.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </SmartSelect>
                  {!p.values.length && <span className="text-muted-foreground text-xs">No {word}s in Masters → Parameters yet.</span>}
                </div>
              )}
            </div>
          )
        }
        const name = p.values.find((x) => x.id === picked)?.name ?? picked
        return (
          <div key={p.id} className="border-primary/30 bg-primary/5 flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
            <p>
              Its {n === 1 ? 'variant is' : `${n} variants are`} <span className="font-medium">{name}</span>: {n === 1 ? 'it is' : 'they are'} given that {word}{' '}
              {madeWhen}
              {renamed.length > 0 && (
                <>
                  {' '}— {named(renamed.map((r) => `${r.from} → ${r.to}`), PREVIEW_CODES)}
                </>
              )}
              . Tick other {word}s on the grid below.
            </p>
            {!readOnly && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground shrink-0"
                title={`Don’t add ${word}`}
                aria-label={`Don’t add ${word}`}
                onClick={() => {
                  const next = { ...value }
                  delete next[p.id]
                  onChange(next)
                }}
              >
                <X size={15} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
