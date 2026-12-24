import type { FormField } from './MasterFormDialog'

/**
 * The brand forms, kept once (15 Dec 2026): Masters → In House Brands and
 * Masters → Outside Brands use them, and so does "+ Add new" in a form's brand
 * box (the manufacturing order), so a brand added there is the same record.
 */

/** The mill's own brands, under the company or under VHAGAR — the same words the Styles master uses. */
export const OWN_KIND_LABEL: Record<'LD_COTTON_MILLS' | 'VHAGAR', string> = {
  LD_COTTON_MILLS: 'LD Cotton Mills',
  VHAGAR: 'VHAGAR',
}

/** One of our own brands. `company` is the parent company's name, shown, not typed: there is only ever one. */
export const inHouseBrandFormFields = (company: string): FormField[] => [
  {
    name: 'name',
    label: 'Brand Name',
    required: true,
    placeholder: 'Stich Code',
    help: 'As it prints on labels and orders',
  },
  {
    name: 'code',
    label: 'Brand Code',
    placeholder: 'ST',
    help: 'Up to 8 letters or digits, made from the name when left blank. New style codes of the brand start with it.',
  },
  {
    name: 'docPrefix',
    label: 'Document prefix',
    placeholder: 'LDC',
    help: 'Its sales orders, quotations and MOs are numbered under it: LDCM-2627-MO0001. At most 4 letters, so the number stays within 16 characters; the brand code when left blank and it is 4 letters or fewer. Every brand shares one running count, so no number repeats.',
  },
  {
    name: 'company',
    label: 'Parent company',
    type: 'readout',
    readout: () => company || 'The company in Settings',
    help: 'Every brand is under the one company: one GSTIN, one set of books, one stock ledger',
  },
  {
    name: 'type',
    label: 'Comes under',
    type: 'select',
    required: true,
    options: Object.entries(OWN_KIND_LABEL).map(([value, label]) => ({ value, label })),
    valueForNew: 'LD_COTTON_MILLS',
    help: "VHAGAR's own lines go under VHAGAR, every other brand under LD Cotton Mills. Each brand keeps its own profit centre either way.",
  },
  {
    name: 'profitCentreName',
    label: 'Profit centre',
    placeholder: 'LD Cotton Mills — B2B & Job Work',
    initial: (r) => (r.costCentre as { name?: string } | null | undefined)?.name ?? '',
    help: 'What its profit is called in Accounts. Left blank, the brand name. Its code is the brand code.',
  },
  {
    name: 'defaultWarehouseId',
    label: 'Default FG store',
    type: 'select',
    optionsFrom: {
      resource: 'warehouses',
      // A store finished goods are kept in: not a process floor, not a sample store.
      filter: (row) => !row.departmentId && row.purpose !== 'SAMPLING' && row.isActive !== false,
    },
    emptyLabel: 'No default store',
    help: 'Where its finished goods come in, unless the receipt says otherwise',
  },
  {
    name: 'isDefault',
    label: 'Default brand',
    type: 'checkbox',
    placeholder: 'B2B and job work are booked under it, and an order whose styles do not say falls back to it',
    help: 'Only one brand is the default. Ticking it here moves it from the brand that has it.',
  },
  { name: 'description', label: 'Description', type: 'textarea', span: 2 },
  {
    name: 'isActive',
    label: 'Active',
    type: 'checkbox',
    checkedForNew: true,
    placeholder: 'Offered on new styles, sales and production orders',
  },
]

/** A customer's own brand, made to their order: an Outside Brand. */
export const outsideBrandFormFields: FormField[] = [
  {
    name: 'name',
    label: 'Brand Name',
    required: true,
    placeholder: 'Raymond',
    help: 'As it prints on labels and orders',
  },
  {
    name: 'type',
    label: 'Kind',
    type: 'select',
    required: true,
    // Only customers' brands here: the mill's own are under In House Brands.
    options: [{ value: 'CUSTOM', label: "Customer's brand" }],
    valueForNew: 'CUSTOM',
    help: "A customer's own brand, made to their order. Your own brands are under In House Brands.",
  },
  { name: 'description', label: 'Description', type: 'textarea', span: 2 },
  {
    name: 'isActive',
    label: 'Active',
    type: 'checkbox',
    checkedForNew: true,
    placeholder: 'Offered on new styles and production orders',
  },
]
