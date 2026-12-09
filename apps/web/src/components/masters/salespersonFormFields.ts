import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * A salesperson as Masters → Salespersons asks for it (9 Dec 2026). Shared so
 * a sales quotation or order adds or changes one exactly as the master does,
 * without leaving the form.
 */

export const salespersonFormFields: FormField[] = [
  { name: 'code', label: 'Code', generated: true },
  { name: 'name', label: 'Salesperson name', required: true, placeholder: 'Rahul Sharma' },
  { name: 'phone', label: 'Phone', placeholder: '+91 98765 43210' },
  { name: 'email', label: 'Email', placeholder: 'rahul@example.com' },
  { name: 'notes', label: 'Notes', type: 'textarea', span: 2, rows: 1, placeholder: 'Mumbai and Gujarat buyers' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on quotations and orders' },
]
