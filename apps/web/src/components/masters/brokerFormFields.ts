import type { FormField } from './MasterFormDialog'

/*
 * The Agent / Broker form: Masters → Agents & Brokers, and the same form
 * opened from a sales order to add or change an agent without leaving it
 * (9 Dec 2026, the owner).
 *
 * Four across on a wider card: who they are and their registration, where
 * they are, then the commission and TDS with the notes beside them. Hints
 * sit in the boxes rather than under them, so it fits without scrolling.
 */
export const brokerFormFields: FormField[] = [
  { name: 'code', label: 'Code', generated: true, section: 'Identity & Contact' },
  {
    name: 'name',
    label: 'Agent Name',
    required: true,
    placeholder: 'Shree Shyam Textile Agency',
    section: 'Identity & Contact',
    span: 2,
  },
  { name: 'phone', label: 'Phone', section: 'Identity & Contact', placeholder: '+91 98765 43210' },
  { name: 'email', label: 'Email', section: 'Identity & Contact', placeholder: 'agent@example.com' },
  {
    name: 'gstin',
    label: 'GSTIN',
    section: 'Identity & Contact',
    placeholder: '27AAACL1234M1Z5',
    uppercase: true,
    derives: { field: 'stateCode', from: (v) => (/^\d{2}/.test(v) ? v.slice(0, 2) : null) },
  },
  { name: 'stateCode', label: 'GST State Code', section: 'Identity & Contact', placeholder: '27 (from the GSTIN)' },
  { name: 'pan', label: 'PAN', section: 'Identity & Contact', placeholder: 'AAACL1234M (for TDS)', uppercase: true },
  { name: 'address', label: 'Address', type: 'textarea', section: 'Address', span: 2, rows: 1 },
  { name: 'city', label: 'City', section: 'Address', placeholder: 'Surat' },
  { name: 'state', label: 'State', section: 'Address', placeholder: 'Maharashtra' },
  {
    name: 'brokeragePercent',
    label: 'Brokerage %',
    type: 'number',
    required: true,
    section: 'Commission & Notes',
    placeholder: '2 (on order value)',
  },
  { name: 'tdsSection', label: 'TDS Section', section: 'Commission & Notes', placeholder: '194H', uppercase: true },
  { name: 'tdsRate', label: 'TDS %', type: 'number', max: 100, section: 'Commission & Notes', placeholder: '5' },
  { name: 'notes', label: 'Notes', type: 'textarea', section: 'Commission & Notes', span: 1, rows: 1 },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Available on new orders', section: 'Commission & Notes' },
]
