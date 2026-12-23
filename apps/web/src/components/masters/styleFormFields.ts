import { createElement } from 'react'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { NextStyleCode } from '@/components/masters/NextStyleCode'
import { StyleColourPicker } from '@/components/masters/StyleColourPicker'
import { StyleFabricPicker } from '@/components/masters/StyleFabricPicker'
import { StyleRoutingField, routingValueOf } from '@/components/masters/StyleRoutingField'
import { StyleSizeRunPicker } from '@/components/masters/StyleSizeRunPicker'
import { WashCarePicker } from '@/components/masters/WashCarePicker'

/*
 * The style form, shared by Masters → Styles and by "Add new style" on a
 * quotation, so a style added from either has the same fields and rules.
 */

export const BRAND_LABEL: Record<'LD_COTTON_MILLS' | 'VHAGAR' | 'CUSTOM', string> = {
  LD_COTTON_MILLS: 'LD Cotton Mills',
  VHAGAR: 'VHAGAR',
  CUSTOM: 'Custom',
}

/**
 * The form for a new value of one of the style lists in Masters → Dropdown
 * Lists, as its own tab there uses and "+ Add new" opens over the style form.
 * The list it belongs to rides along unseen. A garment type also has its short
 * code, the SH in LD-SH-2606.
 */
export const styleListFields = (list: string, label: string, example: string): FormField[] => [
  { name: 'list', label: 'List', showIf: () => false, sendWhenHidden: () => true, valueForNew: list },
  { name: 'label', label, required: true, placeholder: example, span: list === 'GARMENT_TYPE' ? 2 : 3 },
  ...(list === 'GARMENT_TYPE'
    ? [
        {
          name: 'behavesAs',
          label: 'Short code',
          placeholder: 'KR',
          uppercase: true,
          help: 'Two or three letters, in new style codes (LD-KR-2601). Left empty, made from the name',
        } satisfies FormField,
      ]
    : []),
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on the style form' },
]

/**
 * Garment, collar, sleeve and fit: picked from their list in Masters →
 * Dropdown Lists (2 Dec 2026), saved as the word itself. "+ Add new" adds one
 * to the list without leaving the style. A word an older style had that the
 * list does not is kept, marked.
 */
const listSelect = (name: string, label: string, list: string, example: string, section: string, noun: string): FormField => ({
  name,
  label,
  type: 'select',
  section,
  nullWhenEmpty: true,
  optionsFrom: {
    resource: 'dropdown-values',
    valueKey: 'label',
    labelKey: 'label',
    params: { list, sort: 'label', order: 'asc' },
    unlisted: {
      label: 'not in Dropdown Lists',
      help: (v) => `"${v}" is not in Dropdown Lists. It stays as it is; pick one from the list to change it.`,
    },
  },
  createFrom: { fields: styleListFields(list, label, example), title: label, noun, typedInto: 'label' },
})

/*
 * Four across, so the whole style fits without scrolling: what it is on the
 * first rows, how it is made on the next, and the size run beside its
 * colours on the last.
 */
export const styleFormFields: FormField[] = [
  /*
   * The code is made by the system, never typed: LDCM, garment type and
   * season year, then the next number — LDCM-SH-2706 — so no two styles share
   * one and every code reads the same way. While adding, the box shows the
   * code the style will get; once saved it sits in the title bar, locked,
   * because it is on documents by then.
   */
  { name: 'code', label: 'Style Code', generated: true, section: 'Style' },
  {
    name: 'codePreview',
    label: 'Style Code',
    type: 'readout',
    section: 'Style',
    showIf: (v) => !v.code,
    readout: (v) => createElement(NextStyleCode, { brandId: v.brandId, category: v.category, season: v.season }),
    help: 'Given on save: LDCM, garment type, season year and a running number',
  },
  {
    name: 'name',
    label: 'Style Name',
    required: true,
    placeholder: 'Slim Fit Formal Shirt',
    section: 'Style',
    span: 2,
  },
  // From the Brands master, so a brand added there (DCot) is offered here.
  // Its kind (LD Cotton Mills, VHAGAR, Custom) goes with it on save.
  {
    name: 'brandId',
    label: 'Brand',
    type: 'select',
    required: true,
    mustFill: true,
    section: 'Style',
    optionsFrom: { resource: 'brands' },
  },
  // Which of our own brands a customer's style belongs to (23 Dec 2026): its pieces' codes start with that brand's
  // code. Shown only when the Brand is a customer's; a style under one of our own brands is that brand's, and left
  // empty the server gives the default (lib/productCode).
  {
    name: 'inHouseBrandId',
    label: 'In House Brand',
    type: 'select',
    section: 'Style',
    optionsFrom: { resource: 'brands', params: { type: 'LD_COTTON_MILLS,VHAGAR', active: 'true' } },
    noneLabel: 'The default in-house brand',
    showIf: (v, rows) => rows.brandId?.find((b) => b.id === v.brandId)?.type === 'CUSTOM',
    // Out of sight it keeps what the style has (an inactive customer's brand, a sample's style form): never reset.
    sendWhenHidden: () => true,
    help: "Its pieces' codes start with this brand's code (LDCM, VHA)",
  },
  // Required: it is the SH or TR in the style code, which cannot change once saved.
  { ...listSelect('category', 'Garment Type', 'GARMENT_TYPE', 'Shirt', 'Style', 'garment type'), mustFill: true },
  { name: 'season', label: 'Season', section: 'Style', placeholder: 'SS-26' },
  // An item from Raw Materials → Fabric (2 Dec 2026); an older style's typed fabric is kept until one is picked.
  {
    name: 'fabricItemId',
    label: 'Fabric',
    type: 'custom',
    section: 'Style',
    // One column, so GSM sits beside it on the same row (8 Dec 2026).
    span: 1,
    nullWhenEmpty: true,
    render: ({ value, onChange, record }) =>
      createElement(StyleFabricPicker, {
        value,
        onChange,
        typed: typeof record?.fabricType === 'string' && !record?.fabricItemId ? record.fabricType : null,
      }),
  },
  { name: 'gsm', label: 'GSM', type: 'number', section: 'Style', placeholder: '120' },
  listSelect('collarType', 'Collar Type', 'COLLAR_TYPE', 'Cutaway', 'Construction', 'collar type'),
  listSelect('sleeveType', 'Sleeve Type', 'SLEEVE_TYPE', 'Full sleeve', 'Construction', 'sleeve type'),
  listSelect('fit', 'Fit', 'FIT', 'Slim', 'Construction', 'fit'),
  // From Masters → Size Runs, with "+ Add new size run" opening that master's window over the style (8 Dec 2026).
  {
    name: 'sizeGroupId',
    label: 'Size Run',
    type: 'custom',
    section: 'Size & Colour',
    span: 1,
    nullWhenEmpty: true,
    help: 'The sizes it is cut in',
    render: ({ value, onChange }) => createElement(StyleSizeRunPicker, { value, onChange }),
  },
  // Picked from Masters → Parameters → Colour (2 Dec 2026), never typed: one spelling everywhere.
  {
    name: 'colors',
    label: 'Colours',
    type: 'custom',
    section: 'Size & Colour',
    // Beside Size Run, the rest of the row (8 Dec 2026); under it on a narrow screen.
    span: 3,
    render: ({ value, onChange, record }) =>
      createElement(StyleColourPicker, {
        value,
        onChange,
        styleId: typeof record?.id === 'string' ? record.id : undefined,
      }),
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Available for new orders', section: 'Size & Colour' },
  // What the retail tag says: the price, what it is made of, how to wash it.
  {
    name: 'mrp',
    label: 'MRP (₹)',
    type: 'number',
    section: 'Retail Label',
    placeholder: '1499',
    help: 'Inclusive of all taxes. A size can have its own under Barcodes',
  },
  { name: 'composition', label: 'Composition', section: 'Retail Label', placeholder: '100% Cotton', span: 2, help: 'Printed on the retail tag' },
  // From Masters → Dropdown Lists → Wash care (5 Dec 2026); "+ New wash care" adds one there without leaving the style.
  {
    name: 'washCare',
    label: 'Wash Care',
    type: 'custom',
    section: 'Retail Label',
    span: 3,
    help: 'Tick what prints on the retail tag. A wash care with no symbol prints as words',
    render: ({ value, onChange }) => createElement(WashCarePicker, { value, onChange }),
  },
  // Which routing it follows: its garment type's unless another is chosen; a copy to change for this style alone.
  {
    name: 'assignedRoutingId',
    label: 'Routing',
    type: 'custom',
    section: 'Routing',
    nullWhenEmpty: true,
    // The routing chosen, as before; on a new style, a routing made on its form goes with it
    // as newRouting, saved with the style or not at all (8 Dec 2026).
    sendMany: (v) => {
      const { id, draft } = routingValueOf(v)
      return { assignedRoutingId: id || null, ...(draft ? { newRouting: { ...draft.payload, forThisStyle: draft.forThisStyle } } : {}) }
    },
    render: (p) => createElement(StyleRoutingField, p),
  },
]
