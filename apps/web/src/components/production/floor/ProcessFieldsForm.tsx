'use client'

import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { rangeWords, type CaptureField, type FieldValues } from '@/lib/processFields'

/**
 * A process's own fields on a stage form (docs/16 R31): washing's recipe,
 * load no. and shrinkage. One box each, in the template's order, sized for a
 * phone. Process Master's preview shows the same form.
 */
export function ProcessFieldsForm({
  fields,
  values,
  onChange,
  requireFilled = true,
  phone = false,
  idPrefix = 'pf',
}: {
  fields: CaptureField[]
  values: FieldValues
  onChange: (key: string, value: string) => void
  /** Required fields are starred only when they are asked: when pieces were worked. */
  requireFilled?: boolean
  /** One field a row, as a phone shows it. */
  phone?: boolean
  idPrefix?: string
}) {
  if (!fields.length) return null
  return (
    <div className={phone ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4'} data-process-fields>
      {fields.map((f) => {
        const id = `${idPrefix}-${f.key}`
        const v = values[f.key] ?? ''
        const range = rangeWords(f)
        return (
          <div key={f.key} className="block">
            <label htmlFor={id} className="form-label">
              {f.label}
              {f.unit ? ` (${f.unit})` : ''}
              {f.required && requireFilled && <span className="text-destructive ml-0.5">*</span>}
            </label>
            {f.type === 'number' ? (
              <StepInput
                id={id}
                className="form-input min-h-[44px]"
                value={v}
                onValueChange={(x) => onChange(f.key, x)}
                decimals
                step={1}
                min={f.min ?? 0}
                // No cap: a figure typed above the highest is said to be out of range, never quietly lowered.
                aria-label={f.label}
              />
            ) : f.type === 'choice' ? (
              <SmartSelect id={id} className="form-input min-h-[44px]" value={v} onChange={(e) => onChange(f.key, e.target.value)} aria-label={f.label}>
                <option value="">Pick…</option>
                {(f.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </SmartSelect>
            ) : f.type === 'date' ? (
              <input id={id} type="date" className="form-input min-h-[44px]" value={v} onChange={(e) => onChange(f.key, e.target.value)} aria-label={f.label} />
            ) : f.type === 'yesno' ? (
              <div className="grid grid-cols-2 gap-2" role="group" aria-label={f.label}>
                {(['yes', 'no'] as const).map((x) => (
                  <button
                    key={x}
                    type="button"
                    className={`min-h-[44px] rounded-md border text-sm font-medium ${v === x ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground'}`}
                    aria-pressed={v === x}
                    onClick={() => onChange(f.key, v === x ? '' : x)}
                  >
                    {x === 'yes' ? 'Yes' : 'No'}
                  </button>
                ))}
              </div>
            ) : (
              <input id={id} className="form-input min-h-[44px]" value={v} maxLength={200} onChange={(e) => onChange(f.key, e.target.value)} aria-label={f.label} />
            )}
            {range && f.type === 'number' && <p className="text-muted-foreground mt-0.5 text-xs">{range}</p>}
          </div>
        )
      })}
    </div>
  )
}
