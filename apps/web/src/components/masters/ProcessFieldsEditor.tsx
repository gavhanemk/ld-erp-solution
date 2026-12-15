'use client'

import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Smartphone, Trash2 } from 'lucide-react'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ProcessFieldsForm } from '@/components/production/floor/ProcessFieldsForm'
import { APPLIES_AT, FIELD_TYPES, fieldsAt, keyFor, templateProblems, type CaptureField, type FieldValues } from '@/lib/processFields'

/** A field as it is being made: its options typed as one line, split when sent. */
type Row = CaptureField & { optionsText?: string }

const asRows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]).map((f) => ({ ...f, optionsText: f.optionsText ?? (f.options ?? []).join(', ') })) : [])
const splitOptions = (text: string) =>
  text
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
const numOrNull = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/**
 * Process Master's "Fields recorded at this process" (docs/16 R31): what the
 * floor records at this process besides the counts — washing's recipe, load
 * no., shrinkage — and when it is asked: with the work, when goods come back
 * from a unit, or when the pieces are sent on. Beside it, the form as a phone
 * shows it. A field keeps its key when renamed, and an entry saved before
 * keeps the name it had then.
 */
export function ProcessFieldsEditor({ value, onChange, saved }: { value: unknown; onChange: (v: unknown) => void; saved: unknown }) {
  const rows = asRows(value)
  const savedKeys = useMemo(() => new Set(asRows(saved).map((f) => f.key)), [saved])
  const problems = templateProblems(rows)
  const [preview, setPreview] = useState<FieldValues>({})

  const set = (next: Row[]) => onChange(next.map((r) => ({ ...r, options: r.type === 'choice' ? splitOptions(r.optionsText ?? '') : null })))
  const change = (i: number, patch: Partial<Row>) => {
    const next = rows.map((r, j) => (j === i ? { ...r, ...patch } : r))
    // A new field's key follows its name until it is saved; then it stays, so old entries are found again.
    if (patch.label !== undefined && !savedKeys.has(rows[i].key)) {
      next[i].key = keyFor(patch.label, next.filter((_, j) => j !== i).map((r) => r.key))
    }
    set(next)
  }
  const move = (i: number, by: -1 | 1) => {
    const next = [...rows]
    const [r] = next.splice(i, 1)
    next.splice(i + by, 0, r)
    set(next)
  }
  const add = () => set([...rows, { key: keyFor('field', rows.map((r) => r.key)), label: '', type: 'text', required: false, appliesAt: 'work', optionsText: '' }])

  const shown = rows.filter((r) => r.label.trim()).map((r) => ({ ...r, options: r.type === 'choice' ? splitOptions(r.optionsText ?? '') : null }))
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_18rem]" data-fields-editor>
      <div className="space-y-2">
        <p className="text-muted-foreground text-xs">
          What the floor records here besides the counts: a recipe, a load no., shrinkage. The counts — done, damaged, rejected, rework, short — are kept already, so they are never fields. Renaming a field later leaves what was saved before under its old name.
        </p>
        {rows.length === 0 && <p className="text-muted-foreground text-sm">Nothing yet: the floor records only the counts here.</p>}
        {rows.map((r, i) => (
          <div key={i} className="border-border rounded-lg border p-2.5" data-field-row={i}>
            {/* Name and kind on one line; when it is asked, required, and moving it on the next. */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_11rem]">
              <label className="block">
                <span className="form-label">Name</span>
                <input className="form-input" value={r.label} maxLength={60} placeholder="Load no." onChange={(e) => change(i, { label: e.target.value })} aria-label={`Field ${i + 1} name`} />
              </label>
              <label className="block">
                <span className="form-label">Kind</span>
                <SmartSelect className="form-input" value={r.type} onChange={(e) => change(i, { type: e.target.value as Row['type'] })} aria-label={`Field ${i + 1} kind`}>
                  {FIELD_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </SmartSelect>
              </label>
            </div>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="block w-full sm:w-64">
                <span className="form-label">Asked</span>
                <SmartSelect className="form-input" value={r.appliesAt} onChange={(e) => change(i, { appliesAt: e.target.value as Row['appliesAt'] })} aria-label={`Field ${i + 1} asked`}>
                  {APPLIES_AT.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <div className="flex flex-1 items-end gap-1">
                <label className="flex min-h-[38px] items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={r.required} onChange={(e) => change(i, { required: e.target.checked })} aria-label={`Field ${i + 1} required`} />
                  Required
                </label>
                <span className="flex-1" />
                <button type="button" className="btn-ghost p-1.5" title="Move up" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={14} />
                </button>
                <button type="button" className="btn-ghost p-1.5" title="Move down" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={14} />
                </button>
                <button type="button" className="btn-ghost text-destructive p-1.5" title="Remove" aria-label={`Remove field ${i + 1}`} onClick={() => set(rows.filter((_, j) => j !== i))}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            {r.type === 'number' && (
              <div className="mt-2 grid grid-cols-3 gap-2 sm:max-w-md">
                <label className="block">
                  <span className="form-label">Unit</span>
                  <input className="form-input" value={r.unit ?? ''} maxLength={12} placeholder="%" onChange={(e) => change(i, { unit: e.target.value || null })} aria-label={`Field ${i + 1} unit`} />
                </label>
                <label className="block">
                  <span className="form-label">Lowest</span>
                  <StepInput className="form-input" value={r.min == null ? '' : String(r.min)} decimals onValueChange={(v) => change(i, { min: numOrNull(v) })} aria-label={`Field ${i + 1} lowest`} />
                </label>
                <label className="block">
                  <span className="form-label">Highest</span>
                  <StepInput className="form-input" value={r.max == null ? '' : String(r.max)} decimals onValueChange={(v) => change(i, { max: numOrNull(v) })} aria-label={`Field ${i + 1} highest`} />
                </label>
              </div>
            )}
            {r.type === 'choice' && (
              <label className="mt-2 block">
                <span className="form-label">Options</span>
                <input className="form-input" value={r.optionsText ?? ''} placeholder="Enzyme, Stone, Silicone" onChange={(e) => change(i, { optionsText: e.target.value })} aria-label={`Field ${i + 1} options`} />
                <span className="text-muted-foreground text-xs">Separate each with a comma</span>
              </label>
            )}
            {problems.get(i) && <p className="warn-text mt-1 text-xs">{problems.get(i)}</p>}
          </div>
        ))}
        {problems.get(20) && <p className="warn-text text-xs">{problems.get(20)}</p>}
        <button type="button" className="btn-secondary" onClick={add} disabled={rows.length >= 20}>
          <Plus size={14} /> Add a field
        </button>
      </div>
      {/* The form as a phone shows it, point by point. */}
      <div className="border-border bg-background mx-auto w-full max-w-[20rem] self-start rounded-2xl border-2 p-3 xl:sticky xl:top-2" data-phone-preview>
        <p className="text-muted-foreground mb-2 flex items-center gap-1.5 text-xs font-medium">
          <Smartphone size={13} /> On the phone
        </p>
        {!shown.length ? (
          <p className="text-muted-foreground text-xs">The fields appear here as they are named.</p>
        ) : (
          APPLIES_AT.filter((a) => fieldsAt(shown, a.value).length).map((a) => (
            <div key={a.value} className="mb-3">
              <p className="text-foreground mb-1.5 text-xs font-semibold">{a.heading}</p>
              <ProcessFieldsForm fields={fieldsAt(shown, a.value)} values={preview} onChange={(k, v) => setPreview((p) => ({ ...p, [k]: v }))} phone idPrefix={`preview-${a.value}`} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}
