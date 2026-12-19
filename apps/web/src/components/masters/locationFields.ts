import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * The form for a new value of the City or State list in Masters → Dropdown
 * Lists, as its own tab there uses and "+ Add new" opens over the supplier,
 * customer or agent form. The list it belongs to rides along unseen. A city
 * carries a PIN code to start from, a state its two-digit GST code — kept in
 * `behavesAs`, the same spare column garment type keeps its short code in.
 */
export const locationListFields = (list: 'CITY' | 'STATE', label: string, example: string): FormField[] => [
  { name: 'list', label: 'List', showIf: () => false, sendWhenHidden: () => true, valueForNew: list },
  { name: 'label', label, required: true, placeholder: example, span: 2 },
  list === 'CITY'
    ? {
        name: 'behavesAs',
        label: 'PIN Code',
        placeholder: '400001',
        help: 'One to start from — picking this city offers it on the PIN Code box, left there to change',
      }
    : {
        name: 'behavesAs',
        label: 'GST Code',
        placeholder: '27',
        help: 'The two digits a GSTIN from this state starts with',
      },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on supplier, customer and agent forms' },
]

/**
 * City and state, picked from their list in Masters → Dropdown Lists (19 Dec
 * 2026), saved as the word itself — no schema change on the party it is
 * picked for. "+ Add new" adds one to the list without leaving the form. A
 * city or state a party already had that the list does not is kept, marked.
 *
 * Picking one can fill another box on the same form from its PIN code or GST
 * code — `fillsField` names it — the way a GSTIN already fills its state
 * code. Only over a box still empty, or one this same filling last set, so a
 * PIN code typed by hand is never overwritten by a city picked afterwards.
 */
const locationSelect = (name: string, label: string, list: 'CITY' | 'STATE', example: string, section: string, fillsField?: string): FormField => ({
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
  createFrom: { fields: locationListFields(list, label, example), title: label, noun: label.toLowerCase(), typedInto: 'label' },
  ...(fillsField ? { fills: { field: fillsField, from: (row: Record<string, unknown>) => (row.behavesAs as string | null) ?? null } } : {}),
})

export const cityField = (section: string, fillsPincode?: string) => locationSelect('city', 'City', 'CITY', 'Mumbai', section, fillsPincode)
export const stateField = (section: string, fillsStateCode?: string) => locationSelect('state', 'State', 'STATE', 'Maharashtra', section, fillsStateCode)
/** The customer form's billing fields are named `billingCity` / `billingState`. */
export const billingCityField = (section: string, fillsPincode?: string) => ({
  ...locationSelect('city', 'City', 'CITY', 'Mumbai', section, fillsPincode),
  name: 'billingCity',
})
export const billingStateField = (section: string, fillsStateCode?: string) => ({
  ...locationSelect('state', 'State', 'STATE', 'Maharashtra', section, fillsStateCode),
  name: 'billingState',
})
