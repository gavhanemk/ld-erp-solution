import { z } from 'zod'

/*
 * The fields recorded at a process (docs/16 R31, Phase 4): washing's recipe,
 * load no. and shrinkage; embroidery's thread lot. A process keeps a template
 * (Operation.captureFields); a floor save sends values for it; the save keeps
 * each value with the label and unit the field had then ({ key, label, unit,
 * value }), so changing the template later never changes how an old entry
 * reads. Pure: no database, unit-tested by tools/check-capture-fields.ts.
 *
 * Counts are never fields here: received, done, damaged, rejected, rework,
 * short and B-grade are the floor ledger's buckets.
 */

export const FIELD_TYPES = ['number', 'text', 'choice', 'date', 'yesno'] as const
/** When a field is asked: when work is recorded, when a unit's goods come back, when the bundle is sent on (closed at the step). */
export const APPLIES_AT = ['work', 'return', 'close'] as const
export type FieldType = (typeof FIELD_TYPES)[number]
export type AppliesAt = (typeof APPLIES_AT)[number]

/** Words that are the floor ledger's counts: never a field's label or key (R31). */
const COUNTS = ['received', 'receive', 'done', 'damaged', 'damage', 'rejected', 'reject', 'rework', 'short', 'b grade', 'bgrade', 'passed', 'failed', 'pieces', 'pcs', 'qty', 'quantity', 'in hand', 'sent', 'sent on', 'count', 'counted']
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const isCount = (s: string) => {
  const p = plain(s)
  return COUNTS.some((c) => p === c || p === `${c} pieces` || p === `pieces ${c}` || p === `${c} qty`)
}

export const fieldSchema = z.object({
  /** Stays the same when the label is changed: how a value is found again. */
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'A field key is lower-case letters, digits and _, starting with a letter'),
  label: z.string().trim().min(1, 'Give the field a name').max(60),
  type: z.enum(FIELD_TYPES),
  /** For a number: %, cm, kg, °C. */
  unit: z.string().trim().max(12).optional().nullable(),
  /** For a choice: what can be picked. */
  options: z.array(z.string().trim().min(1).max(40)).max(30).optional().nullable(),
  required: z.boolean().default(false),
  min: z.number().finite().optional().nullable(),
  max: z.number().finite().optional().nullable(),
  appliesAt: z.enum(APPLIES_AT).default('work'),
})
export type CaptureField = z.infer<typeof fieldSchema>

/** A process's template, as Process Master saves it: checked whole, and tidied (a unit only on a number, options only on a choice). */
export const templateSchema = z
  .array(fieldSchema)
  .max(20, 'Keep it to 20 fields a process')
  .superRefine((fields, ctx) => {
    const keys = new Set<string>()
    const labels = new Set<string>()
    fields.forEach((f, i) => {
      if (keys.has(f.key)) ctx.addIssue({ code: 'custom', path: [i, 'key'], message: `Two fields share the key "${f.key}".` })
      keys.add(f.key)
      if (labels.has(plain(f.label))) ctx.addIssue({ code: 'custom', path: [i, 'label'], message: `Two fields are called "${f.label}".` })
      labels.add(plain(f.label))
      if (isCount(f.label) || isCount(f.key.replace(/_/g, ' '))) {
        ctx.addIssue({ code: 'custom', path: [i, 'label'], message: `"${f.label}" is a count the floor keeps already (done, damaged, rejected, rework, short): not a field.` })
      }
      if (f.type === 'choice' && new Set((f.options ?? []).map((o) => o.toLowerCase())).size < 2) {
        ctx.addIssue({ code: 'custom', path: [i, 'options'], message: `${f.label}: a choice needs at least two options.` })
      }
      if (f.type === 'number' && f.min != null && f.max != null && f.min > f.max) {
        ctx.addIssue({ code: 'custom', path: [i, 'max'], message: `${f.label}: the lowest (${f.min}) is above the highest (${f.max}).` })
      }
    })
  })
  .transform((fields) =>
    fields.map((f) => ({
      ...f,
      unit: f.type === 'number' ? (f.unit?.trim() || null) : null,
      options: f.type === 'choice' ? [...new Set((f.options ?? []).map((o) => o.trim()))] : null,
      min: f.type === 'number' ? (f.min ?? null) : null,
      max: f.type === 'number' ? (f.max ?? null) : null,
    })),
  )

/** A stored template, read safely: anything that is not a valid template reads as none. */
export function readTemplate(raw: unknown): CaptureField[] {
  if (raw == null) return []
  const r = templateSchema.safeParse(raw)
  return r.success ? r.data : []
}

export const fieldsAt = (fields: CaptureField[], at: AppliesAt) => fields.filter((f) => f.appliesAt === at)

/** What a save sends: the field's key → what was typed or picked. */
export const valuesField = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().nullable()
export type Values = z.infer<typeof valuesField>

/** "Fill in Load no." — not "Load no..". */
const stop = (s: string) => (s.endsWith('.') ? s : `${s}.`)

const rangeWords = (f: CaptureField) => {
  const u = f.unit ? ` ${f.unit}` : ''
  if (f.min != null && f.max != null) return `${f.min} to ${f.max}${u}`
  if (f.min != null) return `at least ${f.min}${u}`
  return `at most ${f.max}${u}`
}

/** One field's value, checked and put in its own form: a number, a trimmed text, one of the options, a date, yes or no. */
function valueSchema(f: CaptureField, requireFilled: boolean) {
  const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
  return z.unknown().transform((v, ctx): string | number | boolean | undefined => {
    const fail = (message: string) => {
      ctx.addIssue({ code: 'custom', message })
      return z.NEVER
    }
    if (empty(v)) return f.required && requireFilled ? fail(`Fill in ${stop(f.label)}`) : undefined
    switch (f.type) {
      case 'number': {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim())
        if (!Number.isFinite(n)) return fail(`${f.label} is a number.`)
        if ((f.min != null && n < f.min) || (f.max != null && n > f.max)) return fail(`${f.label} is ${rangeWords(f)}, not ${n}.`)
        return n
      }
      case 'text': {
        const s = String(v).trim()
        return s.length > 200 ? fail(`${f.label} is at most 200 characters.`) : s
      }
      case 'choice': {
        const s = String(v).trim().toLowerCase()
        const hit = (f.options ?? []).find((o) => o.toLowerCase() === s)
        return hit ?? fail(`${f.label}: pick one of ${(f.options ?? []).join(', ')}.`)
      }
      case 'date': {
        const s = String(v).trim().slice(0, 10)
        return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : fail(`${f.label} is a date.`)
      }
      case 'yesno': {
        if (v === true || v === 'yes' || v === 'true') return true
        if (v === false || v === 'no' || v === 'false') return false
        return fail(`${f.label} is yes or no.`)
      }
    }
  })
}

/**
 * The zod schema a save's values are checked against (R31): the template's
 * fields asked at this point, each its own check; any other key is refused.
 * A required field must be filled only when `requireFilled` (work recorded,
 * goods back): a save of damaged pieces alone needs no recipe.
 */
export function valuesSchema(fields: CaptureField[], at: AppliesAt, opts: { requireFilled: boolean }) {
  const here = fieldsAt(fields, at)
  return z.object(Object.fromEntries(here.map((f) => [f.key, valueSchema(f, opts.requireFilled)]))).strict()
}

/** A saved value: the field as it was when the entry was saved. */
export interface Snapshot {
  key: string
  label: string
  unit: string | null
  value: string | number | boolean
}

/**
 * The values of a save, checked and snapshotted: each with its field's label
 * and unit as they are now. Null when nothing was filled; a refusal in plain
 * words otherwise.
 */
export function snapshotOf(fields: CaptureField[], at: AppliesAt, values: Values, opts: { requireFilled: boolean }): { ok: true; data: Snapshot[] | null } | { ok: false; message: string } {
  const here = fieldsAt(fields, at)
  const given = Object.fromEntries(Object.entries(values ?? {}))
  const stray = Object.keys(given).find((k) => !here.some((f) => f.key === k))
  if (stray) return { ok: false, message: here.length ? `"${stray}" is not one of this process's fields here.` : 'This process records no fields here.' }
  const r = valuesSchema(fields, at, opts).safeParse(given)
  if (!r.success) return { ok: false, message: r.error.issues[0]?.message ?? 'Those fields are not right.' }
  const parsed = r.data as Record<string, string | number | boolean | undefined>
  const data = here.filter((f) => parsed[f.key] !== undefined).map((f) => ({ key: f.key, label: f.label, unit: f.unit ?? null, value: parsed[f.key] as string | number | boolean }))
  return { ok: true, data: data.length ? data : null }
}

/** A saved entry's fields, read safely (anything else reads as none). */
export function readSnapshot(raw: unknown): Snapshot[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (x): x is Snapshot => !!x && typeof x === 'object' && typeof (x as Snapshot).label === 'string' && ['string', 'number', 'boolean'].includes(typeof (x as Snapshot).value),
  )
}

/** A saved entry's fields in words, as they read when it was saved: "Recipe: Enzyme · Load no.: L-17 · Shrinkage length: 3 %". */
export function dataWords(raw: unknown): string | null {
  const s = readSnapshot(raw)
  if (!s.length) return null
  return s.map((x) => `${x.label}: ${typeof x.value === 'boolean' ? (x.value ? 'Yes' : 'No') : x.value}${x.unit ? ` ${x.unit}` : ''}`).join(' · ')
}

/** A key for a new field, from its label: lower-case, _ between words, unique among `taken`. */
export function keyFor(label: string, taken: string[]): string {
  let base = plain(label).replace(/ /g, '_').slice(0, 36) || 'field'
  if (!/^[a-z]/.test(base)) base = `f_${base}`.slice(0, 36)
  let key = base
  for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`
  return key
}
