import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * The form for a new value of the City or State list in Masters → Dropdown
 * Lists, as its own tab there uses and "+ Add new" opens over the supplier,
 * customer or agent form. The list it belongs to rides along unseen. A city
 * carries a PIN code for reference, a state its two-digit GST code — kept in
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
        help: 'For reference only: a party’s PIN Code is typed on its own form',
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
 * Picking a state can fill the form's GST state code from its code —
 * `fillsField` names that box — the way a GSTIN already fills it. Only over a
 * box still empty, or one this same filling last set. A city fills nothing
 * (21 Dec 2026, the owner): one city has many PIN codes, so PIN Code is typed.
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

export const cityField = (section: string) => locationSelect('city', 'City', 'CITY', 'Mumbai', section)
export const stateField = (section: string, fillsStateCode?: string) => locationSelect('state', 'State', 'STATE', 'Maharashtra', section, fillsStateCode)
/** The customer form's billing fields are named `billingCity` / `billingState`. */
export const billingCityField = (section: string) => ({
  ...locationSelect('city', 'City', 'CITY', 'Mumbai', section),
  name: 'billingCity',
})
export const billingStateField = (section: string, fillsStateCode?: string) => ({
  ...locationSelect('state', 'State', 'STATE', 'Maharashtra', section, fillsStateCode),
  name: 'billingState',
})
