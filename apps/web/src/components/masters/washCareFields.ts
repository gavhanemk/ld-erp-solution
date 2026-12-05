import { createElement } from 'react'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { WashSymbolPicker } from '@/components/masters/WashSymbolPicker'

/**
 * A Wash care option (5 Dec 2026): its name, as the style form offers it, and
 * the symbol the retail tag prints for it, or none. Used in Masters → Dropdown
 * Lists and by "+ New wash care" on the style form.
 */
export const washCareFields: FormField[] = [
  { name: 'list', label: 'List', showIf: () => false, sendWhenHidden: () => true, valueForNew: 'WASH_CARE' },
  { name: 'label', label: 'Name', required: true, placeholder: 'Do not wring', span: 3 },
  {
    name: 'behavesAs',
    label: 'Symbol',
    type: 'custom',
    nullWhenEmpty: true,
    span: 3,
    help: 'Printed on the retail tag. No symbol: the name prints as words',
    render: ({ value, onChange }) => createElement(WashSymbolPicker, { value, onChange }),
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on the style form' },
]
