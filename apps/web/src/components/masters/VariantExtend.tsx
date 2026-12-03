'use client'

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
  const renamed = variants
    .map((v) => ({ from: v.code, to: extended.find((x) => x.id === v.id)?.code ?? v.code }))
    .filter((r) => r.from !== r.to)
  // A plain field like the form's others (3 Dec 2026): the value they are, or not set yet.
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {unused.map((p) => {
        const word = p.name.toLowerCase()
        const picked = value[p.id] ?? ''
        const id = `extend-${p.id}`
        return (
          <div key={p.id}>
            <label className="form-label" htmlFor={id}>
              {p.name} of its {n} existing {n === 1 ? 'variant' : 'variants'}
            </label>
            <SmartSelect
              id={id}
              className="form-input"
              value={picked}
              disabled={readOnly}
              onChange={(e) => {
                const next = { ...value }
                if (e.target.value) next[p.id] = e.target.value
                else delete next[p.id]
                onChange(next)
              }}
            >
              <option value="">Not set</option>
              {p.values.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </SmartSelect>
            <p className="form-help">
              {picked
                ? `${madeWhen === 'when you save' ? 'On save' : 'When saved'} they become ${named(renamed.map((r) => r.to), PREVIEW_CODES) || 'coded with it'}.`
                : `They have no ${word} yet. Set it to add more ${word}s.`}
            </p>
          </div>
        )
      })}
    </div>
  )
}
