import type { FormField } from '@/components/masters/MasterFormDialog'
import { processOrChosen } from '@/components/masters/processDepartments'
import { createUomFrom, packUnitOptions } from '@/components/masters/uomFormFields'
import { createHsnFrom } from '@/components/masters/hsnFormFields'

/*
 * A sub-category as Masters → Item Categories asks for it. Shared (4 Dec 2026)
 * so a form that needs one not on its list — Job Work In's Sub-category — adds
 * it exactly as the master does, without leaving the form.
 */

/**
 * The sub-category form: the category it goes under, its name, its process,
 * how its stock is stickered. Laid out in rows (8 Dec 2026, the owner): Category
 * name, Subcategory name and Process side by side; then Track by package and
 * Usual package side by side (HSN Code beside them once a category is picked).
 */
export const subCategoryFormFields: FormField[] = [
  {
    name: 'parentId',
    label: 'Category name',
    type: 'select',
    required: true,
    optionsFrom: { resource: 'item-categories', filter: (row) => !row.parentId && row.itemGroup !== 'EXPENSES' },
    help: 'Raw Materials, Semi-Finished Goods or Finished Goods.',
  },
  {
    name: 'name',
    label: 'Subcategory name',
    required: true,
    help: 'For example Fabric under Raw Materials, or Shirts under Finished Goods.',
  },
  {
    name: 'departmentId',
    label: 'Process',
    type: 'select',
    // Processes only — not Accounts, HR & Admin or Store.
    optionsFrom: { resource: 'departments', filter: processOrChosen('departmentId') },
    help: 'The process that normally uses what is filed here. A new item in it starts with this.',
  },
  // Stock of these items is labelled with QR stickers and issued by scanning.
  {
    name: 'trackPackages',
    label: 'Track by package',
    type: 'checkbox',
    checkedForNew: true,
    placeholder: 'QR sticker on each package',
    help: 'Stickers are made after every inward of items filed here.',
  },
  // How its stock is handed over on a requisition (28 Dec 2026, the owner): typed, or each sticker scanned.
  {
    name: 'issueMode',
    label: 'Issue by',
    type: 'select',
    options: [
      { value: 'QUANTITY', label: 'Quantity' },
      { value: 'SCAN', label: 'Scan each sticker' },
    ],
    showIf: (v) => Boolean(v.trackPackages),
    help: 'Quantity: type how much; its stickers are taken oldest first. Scan each: fabric rolls and serial-tagged items. A new sub-category takes its main category's.',
  },
  // A roll stays tracked on the floor after it is issued (docs/16 R2): fabric.
  {
    name: 'trackOnFloor',
    label: 'Keep tracking after issue',
    type: 'checkbox',
    placeholder: 'Rolls stay on their sticker on the floor',
    showIf: (v) => Boolean(v.trackPackages),
    help: 'For fabric: an issued roll keeps its sticker until it is laid, returned or declared waste, and is issued by scanning it.',
  },
  // From Units of Measure, with "Add new unit"; kept by the unit's name.
  {
    name: 'packUnit',
    label: 'Usual package',
    type: 'select',
    optionsFrom: packUnitOptions,
    createFrom: createUomFrom,
    showIf: (v) => Boolean(v.trackPackages),
    help: 'What one package of these items usually is. It can be changed when the stickers are made.',
  },
  {
    name: 'hsnCode',
    label: 'HSN Code',
    placeholder: '52081200',
    // Offered from the HSN list as you type, with each code's GST beside it.
    suggestFrom: {
      resource: 'hsn-codes',
      valueKey: 'code',
      label: (r) => `${String(r.description ?? '')} · GST ${Number(r.gstRate)}%`,
      notListed: (code) => `${code} is not in Masters → HSN / SAC Codes yet, so it carries no GST rate.`,
    },
    createFrom: createHsnFrom,
    showIf: (v) => Boolean(v.parentId),
    help: 'An item made under it from an opening stock sheet takes this code, and its GST from Masters → HSN / SAC Codes.',
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered when filing an item' },
]
