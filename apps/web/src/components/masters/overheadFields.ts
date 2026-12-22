import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * An overhead's name, kept in Masters → Dropdown Lists → Overheads (22 Dec
 * 2026, the owner): offered as a dropdown on a BOM's Overheads, where "+ Add
 * new" adds one to the list without leaving the BOM. Saved on the BOM as the
 * word itself, as a style's collar or a party's city is.
 */
export const OVERHEAD_LIST = 'OVERHEAD'

export const overheadListFields: FormField[] = [
  { name: 'list', label: 'List', showIf: () => false, sendWhenHidden: () => true, valueForNew: OVERHEAD_LIST },
  { name: 'label', label: 'Overhead', required: true, placeholder: 'Electricity', span: 3 },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: "Offered on a BOM's overheads" },
]
