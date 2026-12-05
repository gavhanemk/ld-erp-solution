import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * A transporter as Masters → Transporters asks for it (5 Dec 2026). Shared so
 * Job Work In's Transport adds a new one exactly as the master does, without
 * leaving the form.
 */

export const transporterFormFields: FormField[] = [
  { name: 'code', label: 'Code', generated: true },
  { name: 'name', label: 'Transporter name', required: true, placeholder: 'Shree Ganesh Roadways' },
  {
    name: 'gstin',
    label: 'GSTIN / Transporter ID',
    placeholder: '27ABCDE1234F1Z5',
    uppercase: true,
    help: 'Its GSTIN, or the 15-character transporter ID an e-way bill asks for',
  },
  { name: 'contactPerson', label: 'Contact person', placeholder: 'Ramesh' },
  { name: 'phone', label: 'Phone', placeholder: '+91 98765 43210' },
  { name: 'notes', label: 'Notes', type: 'textarea', span: 2, rows: 1, placeholder: 'Bhiwandi route, comes Tuesdays' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on Job Work In' },
]
