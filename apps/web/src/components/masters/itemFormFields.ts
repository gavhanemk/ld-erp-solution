import { createElement } from 'react'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { FinishedGoodColours } from '@/components/masters/FinishedGoodColours'
import { createUomFrom, packUnitOptions, QTY_PLACES_OPTIONS } from '@/components/masters/uomFormFields'
import { createHsnFrom } from '@/components/masters/hsnFormFields'
import { groupOfType } from '@ld-erp/shared'
import { api, masterResource } from '@/lib/api'

/** An item's main category and sub-category, from the category it is filed under. */
type CategoryRow = { name?: string; parent?: { name?: string } | null } | null | undefined
const mainOf = (r: Record<string, unknown>) => {
  const c = r.category as CategoryRow
  return String(c?.parent?.name ?? c?.name ?? '')
}
const subOf = (r: Record<string, unknown>) => {
  const c = r.category as CategoryRow
  return c?.parent ? String(c.name ?? '') : ''
}

/*
 * The Items master's form, in one place: Masters → Items shows it, and a BOM
 * adds a component through the same form without leaving the BOM, so an item
 * made either way is made by the same rules.
 */

/** Each item type's name, and the badge the Items list shows it in. */
export const ITEM_TYPE_LABEL: Record<string, { label: string; cls: string }> = {
  RAW_MATERIAL: { label: 'Raw Material', cls: 'badge-info' },
  SEMI_FINISHED: { label: 'Semi Finished', cls: 'badge-warning' },
  FINISHED_GOOD: { label: 'Finished Good', cls: 'badge-success' },
  CONSUMABLE: { label: 'Consumable', cls: 'badge-neutral' },
  PACKING_MATERIAL: { label: 'Packing', cls: 'badge-neutral' },
  TRIM: { label: 'Trim', cls: 'badge-purple' },
  FIXED_ASSET: { label: 'Fixed Asset', cls: 'badge-neutral' },
}

/** A main category is one with no parent; a sub-category sits under one. */
const isMain = (row: Record<string, unknown>) => !row.parentId

/** Whether the category picked on the form (or the one above it) matches — Fabric, Thread. */
function filedUnder(re: RegExp, v: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) {
  if (v.type === 'FINISHED_GOOD') return false
  // Rows are kept under the field that loaded them; both category boxes load the categories.
  const cats = [...(rows.subCategoryId ?? []), ...(rows.mainCategoryId ?? [])]
  const named = (id: unknown) => String(cats.find((c) => c.id === id)?.name ?? '')
  return re.test(named(v.subCategoryId)) || re.test(named(v.mainCategoryId))
}
const isFabric = (v: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => filedUnder(/fabric/i, v, rows)
const isThread = (v: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => filedUnder(/thread/i, v, rows)
/** A poly bag, carton or tape — its own size is set here (26 Dec 2026 audit), not typed into its name. */
const isPacking = (v: Record<string, unknown>, rows: Record<string, Record<string, unknown>[]>) => filedUnder(/packing/i, v, rows)
/** Whether any colour or size is ticked on the form (variantField). */
/** Colour × size cells ticked on the form (an array of combinations), or values ticked the older way. */
const hasTicks = (t: unknown) =>
  Array.isArray(t) ? t.length > 0 : Boolean(t && typeof t === 'object' && Object.values(t as Record<string, unknown[]>).some((ids) => Array.isArray(ids) && ids.length > 0))
// (A matrix's changes — { add, off, on } — count as ticks by the same rule: any list with something in it.)

type Rows = Record<string, Record<string, unknown>[]>
/** An item already saved: its code is on the form, which a new one never has. */
const editing = (v: Record<string, unknown>) => Boolean(v.code)
/** Fabric and thread: always bought in a colour. */
export const comesInAColour = (v: Record<string, unknown>, rows: Rows) => isFabric(v, rows) || isThread(v, rows)
/** Whether the category picked, or the main category above it, comes in colours or sizes (set on Item Categories). */
export function categoryHasParameters(v: Record<string, unknown>, rows: Rows) {
  const cats = [...(rows.subCategoryId ?? []), ...(rows.mainCategoryId ?? [])]
  const has = (id: unknown) => {
    const params = cats.find((c) => c.id === id)?.parameters
    return Array.isArray(params) && params.length > 0
  }
  return v.subCategoryId ? has(v.subCategoryId) || has(v.mainCategoryId) : has(v.mainCategoryId)
}
/**
 * The typed Colour box, kept only for a fabric or thread saved with its colour
 * typed in whose category has no colours set up yet: its colour can still be
 * seen and changed. Anywhere else an item's colours are ticked under Colours &
 * sizes, a saved one's too (the owner, 1 Dec 2026: Edit Item looks like New
 * Item), and a colour typed on it before shows there, read-only — the form
 * has one colour place, never two. Not for an item with variants or a
 * variant: their colours are in the Variants window.
 */
export function typedColourBox(v: Record<string, unknown>, rows: Rows) {
  if (!comesInAColour(v, rows)) return false
  if (hasTicks(v.variantCombinations) || v.isVariant || v.hasVariants) return false
  return editing(v) && !categoryHasParameters(v, rows)
}

/*
 * Four to a row, in two panels, so the whole item fits on one screen:
 *
 *   Item name ........... | Item type   | Unit
 *   Category | Sub category | HSN
 *   Style | Colour                        (a finished good only)
 *   Description ...........................
 *   Standard rate | Reorder level | Minimum | Maximum
 *
 * Category and Sub Category are two boxes over the one `categoryId` the item
 * is filed under: the sub-category when there is one, the main category when
 * there is not.
 *
 * There is no Department box: the server takes the department from the
 * category (the sub-category's own, or else its main category's).
 */
export const itemFormFields: FormField[] = [
  { name: 'code', label: 'Item Code', generated: true, section: 'Identity' },
  /*
   * The tab of Items & Products the item is in, as its category says: not a
   * box (the Category is), only what decides which boxes show — a style and
   * colour for a finished good, sticker settings for the rest. Never sent: the
   * server gives the item its type from the category.
   */
  {
    name: 'group',
    label: 'Group',
    type: 'readout',
    showIf: () => false,
    initial: (r) => groupOfType(String(r.type ?? '')),
  },
  // What an item is in the colours and sizes scheme (lib/variants): never boxes, never sent.
  { name: 'isVariant', label: 'Variant', type: 'readout', showIf: () => false, initial: (r) => Boolean(r.parentItemId) },
  { name: 'hasVariants', label: 'Has variants', type: 'readout', showIf: () => false, initial: (r) => Number((r._count as { variants?: number } | undefined)?.variants ?? 0) > 0 },
  {
    name: 'name',
    label: 'Item Name',
    required: true,
    placeholder: 'Cotton Poplin 40s',
    section: 'Identity',
    span: 2,
    // Warns against the other items filed under the same category (a
    // sub-category wins over its main category, the same rule the save
    // itself follows), so a raw material is never compared against a
    // finished good of a similar name.
    duplicateCheck: {
      resource: 'items',
      // Parent and stand-alone items only: a variant is its parent's colour or size, not another item.
      paramsFrom: (v) => {
        const categoryId = (v.subCategoryId || v.mainCategoryId) as string | undefined
        return categoryId ? { categoryId, variants: 'false' } : null
      },
      // Editing an item never warns about its own variants, its parent or its siblings.
      familyKey: 'parentItemId',
      // "Cotton Poplin 40s Lavender" is Cotton Poplin 40s in Lavender (21 Dec 2026): another colour of it goes
      // on it as a colour, so the name is also compared without the Colours master's names.
      ignoreWordsFrom: () =>
        api.get<{ data: { values: Array<{ name: string }> } }>('/masters/styles/colours').then((r) => r.data.values.map((v) => v.name)),
      // ...and only when what else is filled in agrees: the unit, and the HSN code and design no. where both have one.
      sameDetails: (row, v) => {
        const filled = (x: unknown) => String(x ?? '').trim() !== ''
        const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
        const agree = (key: string) => !filled(v[key]) || !filled(row[key]) || same(row[key], v[key])
        return (!filled(v.uomId) || same(row.uomId, v.uomId)) && agree('hsnCode') && agree('designNo')
      },
      // A colour typed in the Colour box, when the name does not say one.
      colourFrom: (v) => String(v.fabricColour || v.color || ''),
      // On Save: the look-alike's details beside the form's, and its colours and sizes (1 Dec 2026).
      confirm: {
        compare: [
          { label: 'Category', existing: (r) => mainOf(r), typed: 'mainCategoryId' },
          { label: 'Subcategory', existing: (r) => subOf(r), typed: 'subCategoryId' },
          { label: 'Unit of measure', existing: (r) => String((r.uom as { name?: string } | null)?.name ?? ''), typed: 'uomId' },
          { label: 'Standard rate', existing: (r) => (r.standardRate == null ? '' : String(Number(r.standardRate))), typed: 'standardRate', number: true },
          { label: 'HSN code', existing: (r) => String(r.hsnCode ?? ''), typed: 'hsnCode', raw: true },
          { label: 'Description', existing: (r) => String(r.description ?? ''), typed: 'description' },
        ],
        extra: async (r) => {
          const count = Number((r._count as { variants?: number } | undefined)?.variants ?? 0)
          if (!count) return null
          const res = await masterResource<Record<string, unknown>>('items').list({ parentItemId: String(r.id), limit: 200 })
          const rows = (res as { data?: Record<string, unknown>[] }).data ?? []
          const colours = [...new Set(rows.map((x) => String(x.color ?? '')).filter(Boolean))]
          const sizes = [...new Set(rows.map((x) => String(x.size ?? '')).filter(Boolean))]
          return [`${count} variant${count === 1 ? '' : 's'}`, colours.length && `Colours: ${colours.join(', ')}`, sizes.length && `Sizes: ${sizes.join(', ')}`]
            .filter(Boolean)
            .join(' · ')
        },
        // The server's own rule (lib/itemMaster itemUniqueScope): the same name is the same item
        // unless the design number or colour differs — a finished good by its name alone.
        identical: (r, v) => {
          const t = (x: unknown) => String(x ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
          if (t(r.name) !== t(v.name)) return false
          if (String(r.type ?? '') === 'FINISHED_GOOD') return true
          return t(r.designNo) === t(v.designNo) && t(r.color) === t(v.color) && !t(r.size)
        },
      },
    },
  },
  {
    name: 'mainCategoryId',
    label: 'Category',
    type: 'select',
    required: true,
    section: 'Identity',
    sendAs: 'categoryId',
    // The category decides what the item is: its tab (group) is filled from it.
    // Colours and sizes ticked belong to the category they were ticked for.
    resets: ['subCategoryId', 'group', 'variantCombinations'],
    fills: { field: 'group', from: (row) => row.itemGroup },
    // Every main category of Items & Products; the expense heads have a master of their own.
    optionsFrom: {
      resource: 'item-categories',
      filter: (row) => isMain(row) && row.itemGroup !== 'EXPENSES',
    },
    initial: (r) => {
      const c = r.category as { parentId?: string | null } | null
      return c?.parentId ?? r.categoryId
    },
  },
  {
    name: 'subCategoryId',
    label: 'Sub Category',
    type: 'select',
    section: 'Identity',
    sendAs: 'categoryId',
    emptyLabel: 'None under this category',
    mustFill: 'ifOptions',
    resets: ['variantCombinations'],
    // Always on the form; its list comes from the Category, so it says to pick that first.
    emptyLabelFor: (v) => (v.mainCategoryId ? undefined : 'Pick the Category first'),
    optionsFrom: {
      resource: 'item-categories',
      filter: (row, values) => Boolean(values.mainCategoryId) && row.parentId === values.mainCategoryId,
    },
    initial: (r) => {
      const c = r.category as { parentId?: string | null } | null
      return c?.parentId ? r.categoryId : ''
    },
  },
  /*
   * Laid out in rows (8 Dec 2026, the owner: "arrange new item form
   * structurally"): Item Name, Category and Sub Category first; then — for a
   * finished good — its Style and Colour, Unit of Measure and HSN Code; the
   * Description beside Unit and HSN on a raw material, or a row of its own.
   */
  {
    name: 'styleId',
    label: 'Style',
    type: 'select',
    required: true,
    section: 'Identity',
    // A style still in sampling gets its items when its sample is handed over.
    optionsFrom: { resource: 'styles', filter: (row) => row.stage !== 'DEVELOPMENT' },
    showIf: (v) => v.group === 'FINISHED_GOODS',
    help: 'Which garment this is — the item is the style, its colours its variants',
  },
  // A finished good made before colours were variants (or one of the variants): the style in one colour, as before.
  {
    name: 'color',
    label: 'Colour',
    type: 'select',
    required: true,
    section: 'Identity',
    optionsFromField: { field: 'styleId', resource: 'styles', arrayKey: 'colors' },
    showIf: (v) => v.group === 'FINISHED_GOODS' && Boolean(v.styleId) && Boolean(v.isVariant),
    // One made the old way shows its colour in the blocks below ("this item"), and keeps it unless colours are added.
    sendWhenHidden: (v) => Boolean(v.code && v.color && !v.hasVariants),
    help: "One of the style's own colours — add more on the Style if it isn't listed",
  },
  {
    name: 'uomId',
    label: 'Unit of Measure',
    type: 'select',
    required: true,
    section: 'Identity',
    optionsFrom: { resource: 'uoms' },
    // A unit not in the list is added here and kept in Masters → Units of Measure.
    createFrom: createUomFrom,
  },
  {
    name: 'hsnCode',
    label: 'HSN Code',
    section: 'Identity',
    placeholder: '52081200',
    // Set on the main item only: a colour or size is never taxed differently
    // from the item it is a variant of. See hsnCodeFollowsParent below.
    showIf: (v) => !v.isVariant,
    // Out of sight on a variant, not cleared: its value still comes from the
    // main item (lib/variants followParentTax), never from this hidden box.
    sendWhenHidden: (v) => Boolean(v.isVariant),
    // Offered from the HSN list as you type, with each code's GST beside it.
    // A code not listed yet can still be typed.
    suggestFrom: {
      resource: 'hsn-codes',
      valueKey: 'code',
      label: (r) => `${String(r.description ?? '')} · GST ${Number(r.gstRate)}%`,
      notListed: (code) => `${code} is not in Masters → HSN / SAC Codes yet, so it carries no GST rate.`,
    },
    // A code not listed yet is added to Masters → HSN / SAC Codes from here,
    // over this form, and put in the box.
    createFrom: createHsnFrom,
    help: 'GST comes from this code in Masters → HSN / SAC Codes',
  },
  /*
   * A variant's own HSN code used to be a copy taken when it was made — so a
   * colour added before the main item had an HSN code kept carrying none,
   * even once the main item was given one (the owner, 17 Dec 2026: a sales
   * order still would not take GST for a colour whose main item plainly had
   * a code). Shown here, not as a box, so there is nowhere left for a variant
   * to be set apart from the item it is a colour or size of; change the HSN
   * code on the main item and every variant now follows it on its own save.
   */
  {
    name: 'hsnCodeFollowsParent',
    label: 'HSN Code',
    type: 'readout',
    section: 'Identity',
    showIf: (v) => Boolean(v.isVariant),
    readout: (v) => (v.hsnCode ? String(v.hsnCode) : '—'),
    help: "Follows its main item's HSN code — change it there",
  },
  /*
   * The process that uses the item (9 Dec 2026, the owner: back on the form,
   * optional; it was the Department box until 24 Oct). Picked by hand only —
   * not filled from the sub-category — and saved empty when left empty.
   */
  {
    name: 'departmentId',
    label: 'Process',
    type: 'select',
    section: 'Identity',
    // Only the departments that are a process in Routing Masters (and the one an item already has).
    optionsFrom: { resource: 'departments', filter: (row, values) => Boolean(row.isProcess) || row.id === values.departmentId },
    // Left empty, the item has no process: sent as none, so the server does not take the category's.
    nullWhenEmpty: true,
    help: 'Optional',
  },
  /*
   * A finished good is the style, one item, its colours its variants (8 Dec
   * 2026, the owner): the style's colours as blocks to tick, all ticked on a
   * new item; on Edit, the made ones fixed and new ones to add.
   */
  {
    name: 'variantColours',
    label: 'Colours',
    type: 'custom',
    section: 'Identity',
    showIf: (v) => v.group === 'FINISHED_GOODS' && Boolean(v.styleId) && !v.isVariant,
    render: ({ values, value, onChange, openExisting }) =>
      createElement(FinishedGoodColours, {
        key: String(values.styleId),
        styleId: String(values.styleId),
        value,
        onChange,
        itemCode: values.code ? String(values.code) : undefined,
        // One made the old way, the style in one colour: that colour is this item's own.
        ownColour: values.code && values.color && !values.hasVariants ? String(values.color) : undefined,
        openExisting,
      }),
  },
  /*
   * A fabric's Design No. and Colour (27 Nov 2026), asked only when the item
   * is filed under Fabric; a thread's Colour, under Thread. Each is set up one
   * colour per item, and a purchase order shows them, pre-filled, when it
   * picks the item. The colour is saved in the item's own Colour, which a
   * finished good's box above fills from its style instead.
   */
  {
    name: 'designNo',
    label: 'Design No.',
    section: 'Identity',
    placeholder: '1164',
    showIf: (v, rows) => isFabric(v, rows),
    help: "As written on the supplier's challan — printed just as typed",
  },
  {
    name: 'lengthIn',
    label: 'Length (in)',
    type: 'number',
    section: 'Identity',
    placeholder: '10',
    showIf: (v, rows) => isPacking(v, rows),
    help: 'A poly bag, carton or label — its own size, so it can be found and compared, not just typed into its name',
  },
  {
    name: 'widthIn',
    label: 'Width (in)',
    type: 'number',
    section: 'Identity',
    placeholder: '14',
    showIf: (v, rows) => isPacking(v, rows),
  },
  {
    name: 'heightIn',
    label: 'Height (in)',
    type: 'number',
    section: 'Identity',
    placeholder: '12',
    showIf: (v, rows) => isPacking(v, rows),
    help: 'A carton only — leave blank for a flat item like a poly bag or a label',
  },
  {
    name: 'fabricColour',
    label: 'Colour',
    section: 'Identity',
    sendAs: 'color',
    placeholder: 'Navy',
    // One colour box only: see typedColourBox.
    showIf: (v, rows) => typedColourBox(v, rows),
    // Out of sight on a fabric or thread whose colours are ticked instead, its typed colour is
    // still the item's (shown read-only under Colours & sizes): sent as it is, never cleared.
    sendWhenHidden: (v, rows) => comesInAColour(v, rows),
    initial: (r) => (r.type === 'FINISHED_GOOD' ? '' : ((r.color as string | null) ?? '')),
    help: 'One colour per item — set up another item for another colour',
  },
  {
    name: 'description',
    label: 'Description',
    type: 'textarea',
    section: 'Identity',
    // Beside Unit, HSN and Process when the row has room (9 Dec 2026: Process took the second column it had);
    // the whole row when a style, colour or design number fills it.
    spanIf: (v, rows) => (v.group === 'FINISHED_GOODS' || isFabric(v, rows) || typedColourBox(v, rows) ? undefined : 1),
  },
  {
    name: 'standardRate',
    label: 'Standard Rate (₹)',
    type: 'number',
    section: 'Costing & Stock',
    placeholder: '145.50',
    help: 'Used to cost a BOM',
  },
  {
    name: 'reorderLevel',
    label: 'Reorder Level',
    type: 'number',
    section: 'Costing & Stock',
    placeholder: '500',
    help: 'Alert when stock falls below this',
  },
  { name: 'minStock', label: 'Minimum Stock', type: 'number', section: 'Costing & Stock' },
  { name: 'maxStock', label: 'Maximum Stock', type: 'number', section: 'Costing & Stock' },
  // How its QR stickers start out after an inward. The sticker window can
  // change them, and its "Remember" tick saves the change back here.
  // From Units of Measure, with "Add new unit"; kept by the unit's name.
  {
    name: 'packUnit',
    label: 'Sticker Package',
    type: 'select',
    optionsFrom: packUnitOptions,
    createFrom: createUomFrom,
    noneLabel: 'As the category says',
    section: 'Costing & Stock',
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'What one sticker goes on — Packet, Box, Roll and so on. Leave blank to use its category’s usual package',
  },
  {
    name: 'packQty',
    label: 'Qty per Sticker',
    type: 'number',
    section: 'Costing & Stock',
    placeholder: '100',
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'How much one sticker covers — 50 for a packet of 50 buttons. Empty: a roll or box gets one sticker each; anything else gets one sticker for everything received',
  },
  // What is inside one unit, so a sticker on a box says how many pieces.
  // Printed on the sticker only — unlike Qty per Sticker, it never changes
  // how many stickers are made (16 Dec 2026, the owner: the two looked alike).
  {
    name: 'contentQty',
    label: 'One Unit Holds',
    type: 'number',
    section: 'Costing & Stock',
    placeholder: '144',
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'Only printed on the sticker as extra information — a box of 144 buttons is 144. It does not change how many stickers print',
  },
  {
    name: 'contentUnit',
    label: 'Counted In',
    type: 'text',
    section: 'Costing & Stock',
    placeholder: 'pcs',
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'What those pieces are counted in: pcs, m, gross… Left empty, it reads pcs',
  },
  // Two stickers on every carton (one each side): copies of each of its stickers.
  {
    name: 'labelCopies',
    label: 'Sticker Copies',
    type: 'select',
    section: 'Costing & Stock',
    noneLabel: 'As Sticker settings say',
    options: [
      { value: '1', label: 'One' },
      { value: '2', label: 'Two' },
      { value: '3', label: 'Three' },
      { value: '4', label: 'Four' },
      { value: '5', label: 'Five' },
    ],
    nullWhenEmpty: true,
    initial: (r) => (r.labelCopies == null ? '' : String(r.labelCopies)),
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'How many of each sticker print — two if a carton needs one on each side',
  },
  // Whether 2.5 of it can be asked for, issued or bought; normally its unit decides.
  {
    name: 'decimalPlaces',
    label: 'Quantities',
    type: 'select',
    section: 'Costing & Stock',
    noneLabel: 'As its unit',
    options: QTY_PLACES_OPTIONS,
    nullWhenEmpty: true,
    initial: (r) => (r.decimalPlaces == null ? '' : String(r.decimalPlaces)),
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    help: 'Whole numbers, or decimals like 2.5 — normally set by its Unit of Measure. Change this only if this one item is counted differently',
  },
  // Sent to a job worker, a mould, die, screen or frame has no GST return-by date (R11).
  {
    name: 'isToolOrDie',
    label: 'Tool, mould or die',
    type: 'checkbox',
    placeholder: 'Printing screen, embroidery frame, mould',
    section: 'Costing & Stock',
    showIf: (v) => v.group !== 'FINISHED_GOODS',
    sendWhenHidden: () => true,
    help: 'Sent for job work, it has no one-year deadline to come back',
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Available for new documents' },
]

/*
 * The same form, opened for one style's colour from a manufacturing order's Add item (31 Dec 2026, the owner:
 * picking a category made the Style box disappear). What is made there is that style's own finished garment, so
 * only the Finished Goods categories are offered, and the Style and its Colours stay on the form whichever of them
 * is picked — none of them can turn it into a raw material. Masters → Items keeps the form exactly as it is.
 */
export const finishedItemFormFields: FormField[] = itemFormFields.map((f): FormField => {
  if (f.name === 'mainCategoryId') {
    return {
      ...f,
      // The group stays a finished good's; picking a category no longer clears it.
      resets: ['subCategoryId', 'variantCombinations'],
      optionsFrom: { resource: 'item-categories', filter: (row) => isMain(row) && row.itemGroup === 'FINISHED_GOODS' },
      emptyLabel: 'No Finished Goods category yet: add one in Masters → Item Categories',
    }
  }
  if (f.name === 'styleId') return { ...f, showIf: () => true }
  if (f.name === 'color') return { ...f, showIf: (v) => Boolean(v.styleId) && Boolean(v.isVariant) }
  if (f.name === 'variantColours') return { ...f, showIf: (v) => Boolean(v.styleId) && !v.isVariant }
  return f
})

