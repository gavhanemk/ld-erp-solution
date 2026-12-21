import type { FormField } from '@/components/masters/MasterFormDialog'
import { ParentVariantPicker, VariantPicker } from '@/components/masters/VariantPicker'
import { categoryHasParameters, comesInAColour, typedColourBox } from '@/components/masters/itemFormFields'
import { changesIn } from '@/components/masters/variantCombos'

/*
 * The item form's Colours & sizes (1 Dec 2026), for Masters → Items and Item
 * Categories, where an item is set up for good. Shown once the category
 * picked comes in colours or sizes (its own, or its main category's), on Raw
 * Materials only, for a new item and a saved one alike. A BOM or MO adding a
 * component in passing leaves it out: a component is one colour and size,
 * never their parent.
 */

type Rows = Record<string, Record<string, unknown>[]>

/** The category the item is filed under: the sub-category, else the main one. */
const filedIn = (v: Record<string, unknown>) => String(v.subCategoryId || v.mainCategoryId || '')

/** Whether the category picked, or the main category above it, has colours or sizes. */
function comesInColoursOrSizes(v: Record<string, unknown>, rows: Rows) {
  if (v.group !== 'RAW_MATERIALS') return false
  // One colour place on the form: an item kept with its colour typed shows that box instead.
  if (typedColourBox(v, rows)) return false
  // A new fabric or thread always shows it: where its category has no colours set up yet, it says how to set them.
  if (!v.code && comesInAColour(v, rows)) return true
  return categoryHasParameters(v, rows)
}

export const variantValuesField: FormField = {
  // The colour × size cells ticked (2 Dec 2026): exactly these are made on Save (lib/variants),
  // and the variants unticked or ticked again are switched off or on — never removed.
  name: 'variantCombinations',
  sendMany: (v) => {
    const c = changesIn(v)
    return { variantCombinations: c.add, variantSwitch: { off: c.off, on: c.on }, variantExtend: c.extend ?? null, variantAdopt: c.adopt ?? null }
  },
  label: 'Tick the colours and sizes it comes in',
  type: 'custom',
  section: 'Colours & sizes',
  showIf: comesInColoursOrSizes,
  render: ({ values, value, onChange, record }) =>
    // An item with variants already (2 Dec 2026): the colours and sizes it has, fixed, and new ones to add.
    values.hasVariants && !values.isVariant && record?.id ? (
      <ParentVariantPicker key={`${String(record.id)}-${filedIn(values)}`} itemId={String(record.id)} value={value} onChange={onChange} categoryId={filedIn(values)} />
    ) : (
      <VariantPicker
        key={filedIn(values)}
        categoryId={filedIn(values)}
        value={value}
        onChange={onChange}
        // A variant's colours and sizes are its parent's; a plain item's are ticked here.
        locked={Boolean(values.hasVariants || values.isVariant)}
        // A saved fabric's or thread's colour typed on it before, shown read-only (never on a new item).
        typedColour={values.code ? String(values.fabricColour ?? '').trim() : ''}
        // A saved item's code, so its variants' codes can be shown before Save.
        code={values.code ? String(values.code) : undefined}
        // A saved one with stock of its own stays as one of its colours (21 Dec 2026): asked about by id, named by its name.
        itemId={record?.id ? String(record.id) : undefined}
        itemName={String(values.name ?? '')}
      />
    ),
}

/** The item form with Colours & sizes after its Identity panel. */
export function withVariantPicker(fields: FormField[]): FormField[] {
  const at = fields.findIndex((f) => f.name === 'description')
  return at < 0 ? [...fields, variantValuesField] : [...fields.slice(0, at + 1), variantValuesField, ...fields.slice(at + 1)]
}
