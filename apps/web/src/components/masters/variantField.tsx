import type { FormField } from '@/components/masters/MasterFormDialog'
import { VariantPicker } from '@/components/masters/VariantPicker'
import { comesInAColour, typedColourBox } from '@/components/masters/itemFormFields'

/*
 * The item form's Colours & sizes (1 Dec 2026), for Masters → Items and Item
 * Categories, where an item is set up for good. Shown once the category
 * picked comes in colours or sizes (its own, or its main category's), on Raw
 * Materials only. A BOM or MO adding a component in passing leaves it out: a
 * component is one colour and size, never their parent.
 */

type Rows = Record<string, Record<string, unknown>[]>

/** The category the item is filed under: the sub-category, else the main one. */
const filedIn = (v: Record<string, unknown>) => String(v.subCategoryId || v.mainCategoryId || '')

/** Whether the category picked, or the main category above it, has colours or sizes. */
function comesInColoursOrSizes(v: Record<string, unknown>, rows: Rows) {
  if (v.group !== 'RAW_MATERIALS') return false
  // One colour place on the form: an item kept with its colour typed shows that box instead.
  if (typedColourBox(v, rows)) return false
  // A new fabric or thread always shows it: where its category has no colours set up yet, it says where to set them.
  if (!v.code && comesInAColour(v, rows)) return true
  const cats = [...(rows.subCategoryId ?? []), ...(rows.mainCategoryId ?? [])]
  const has = (id: unknown) => {
    const params = cats.find((c) => c.id === id)?.parameters
    return Array.isArray(params) && params.length > 0
  }
  return v.subCategoryId ? has(v.subCategoryId) || has(v.mainCategoryId) : has(v.mainCategoryId)
}

export const variantValuesField: FormField = {
  name: 'variantValues',
  label: 'Tick the colours and sizes it comes in',
  type: 'custom',
  section: 'Colours & sizes',
  showIf: comesInColoursOrSizes,
  render: ({ values, value, onChange, record }) => (
    <VariantPicker key={filedIn(values)} categoryId={filedIn(values)} value={value} onChange={onChange} editing={Boolean(record?.id)} />
  ),
}

/** The item form with Colours & sizes after its Identity panel. */
export function withVariantPicker(fields: FormField[]): FormField[] {
  const at = fields.findIndex((f) => f.name === 'description')
  return at < 0 ? [...fields, variantValuesField] : [...fields.slice(0, at + 1), variantValuesField, ...fields.slice(at + 1)]
}
