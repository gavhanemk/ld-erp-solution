/*
 * The fields recorded at a process (docs/16 R31, Phase 4), on the screen:
 * Process Master's editor and every stage form use these. The server checks
 * them again (apps/api/src/services/sticker/captureFields.ts), in the same
 * words; this only says it sooner.
 */

export type FieldType = 'number' | 'text' | 'choice' | 'date' | 'yesno'
export type AppliesAt = 'work' | 'return' | 'close'

export interface CaptureField {
  key: string
  label: string
  type: FieldType
  unit?: string | null
  options?: string[] | null
  required: boolean
  min?: number | null
  max?: number | null
  appliesAt: AppliesAt
}

/** What a form holds while it is filled: the field's key → what was typed or picked ('' for nothing yet). */
export type FieldValues = Record<string, string>

export const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'number', label: 'Number' },
  { value: 'text', label: 'Text' },
  { value: 'choice', label: 'Pick from a list' },
  { value: 'date', label: 'Date' },
  { value: 'yesno', label: 'Yes or no' },
]

export const APPLIES_AT: Array<{ value: AppliesAt; label: string; heading: string }> = [
  { value: 'work', label: 'When work is recorded', heading: 'Recorded with the work' },
  { value: 'return', label: 'When goods come back from a unit', heading: 'Recorded when goods come back' },
  { value: 'close', label: 'When sent on', heading: 'Recorded when sent on' },
]

export const fieldsAt = (fields: CaptureField[] | null | undefined, at: AppliesAt) => (fields ?? []).filter((f) => f.appliesAt === at)

/** "0 to 15 %", "at least 2 kg": a number field's range in words, or null. */
export function rangeWords(f: CaptureField): string | null {
  if (f.type !== 'number' || (f.min == null && f.max == null)) return null
  const u = f.unit ? ` ${f.unit}` : ''
  if (f.min != null && f.max != null) return `${f.min} to ${f.max}${u}`
  if (f.min != null) return `at least ${f.min}${u}`
  return `at most ${f.max}${u}`
}

/**
 * What is wrong with what has been filled in, in the server's words, or null.
 * A required field is asked only when `requireFilled` (pieces were worked).
 */
export function fieldProblem(fields: CaptureField[], values: FieldValues, requireFilled: boolean): string | null {
  for (const f of fields) {
    const v = (values[f.key] ?? '').trim()
    if (!v) {
      if (f.required && requireFilled) return `Fill in ${f.label.endsWith('.') ? f.label : `${f.label}.`}`
      continue
    }
    if (f.type === 'number') {
      const n = Number(v.replace(/,/g, ''))
      if (!Number.isFinite(n)) return `${f.label} is a number.`
      if ((f.min != null && n < f.min) || (f.max != null && n > f.max)) return `${f.label} is ${rangeWords(f)}, not ${n}.`
    }
    if (f.type === 'text' && v.length > 200) return `${f.label} is at most 200 characters.`
    if (f.type === 'choice' && !(f.options ?? []).some((o) => o.toLowerCase() === v.toLowerCase())) return `${f.label}: pick one of ${(f.options ?? []).join(', ')}.`
  }
  return null
}

/** What a save sends: only what was filled in, numbers as numbers, yes or no as true or false. */
export function fieldData(fields: CaptureField[], values: FieldValues): Record<string, string | number | boolean> | undefined {
  const out: Record<string, string | number | boolean> = {}
  for (const f of fields) {
    const v = (values[f.key] ?? '').trim()
    if (!v) continue
    out[f.key] = f.type === 'number' ? Number(v.replace(/,/g, '')) : f.type === 'yesno' ? v === 'yes' : v
  }
  return Object.keys(out).length ? out : undefined
}

const COUNTS = ['received', 'receive', 'done', 'damaged', 'damage', 'rejected', 'reject', 'rework', 'short', 'b grade', 'bgrade', 'passed', 'failed', 'pieces', 'pcs', 'qty', 'quantity', 'in hand', 'sent', 'sent on', 'count', 'counted']
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const isCount = (s: string) => {
  const p = plain(s)
  return COUNTS.some((c) => p === c || p === `${c} pieces` || p === `pieces ${c}` || p === `${c} qty`)
}

/** What is wrong with a template as it is being made, field by field (index → words). */
export function templateProblems(fields: CaptureField[]): Map<number, string> {
  const out = new Map<number, string>()
  const labels = new Map<string, number>()
  fields.forEach((f, i) => {
    const label = f.label.trim()
    if (!label) out.set(i, 'Give the field a name.')
    else if (isCount(label)) out.set(i, `"${label}" is a count the floor keeps already (done, damaged, rejected, rework, short): not a field.`)
    else if (labels.has(plain(label))) out.set(i, `Two fields are called "${label}".`)
    else if (f.type === 'choice' && new Set((f.options ?? []).map((o) => o.trim().toLowerCase()).filter(Boolean)).size < 2) out.set(i, 'A choice needs at least two options.')
    else if (f.type === 'number' && f.min != null && f.max != null && f.min > f.max) out.set(i, `The lowest (${f.min}) is above the highest (${f.max}).`)
    if (label) labels.set(plain(label), i)
  })
  if (fields.length > 20) out.set(20, 'Keep it to 20 fields a process.')
  return out
}

/** A key for a new field, from its label: lower-case, _ between words, unique among `taken`. Kept when the label changes later. */
export function keyFor(label: string, taken: string[]): string {
  let base = plain(label).replace(/ /g, '_').slice(0, 36) || 'field'
  if (!/^[a-z]/.test(base)) base = `f_${base}`.slice(0, 36)
  let key = base
  for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`
  return key
}
