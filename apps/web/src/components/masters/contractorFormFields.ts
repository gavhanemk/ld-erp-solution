import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * The contractor form, shared by Routing Masters → Contractors and by "Add
 * new contractor" on a routing step.
 */

export const contractorFormFields: FormField[] = [
  { name: 'code', label: 'Code', generated: true, section: 'Contractor' },
  // Name and phone on one row, the processes on the next, the notes under them (22 Dec 2026, the owner: structured).
  { name: 'name', label: 'Name', required: true, placeholder: 'Ramesh Patil', section: 'Contractor', span: 2 },
  { name: 'phone', label: 'Phone', section: 'Contractor', placeholder: '+91 98765 43210' },
  {
    name: 'operationIds',
    label: 'Processes',
    type: 'chips',
    required: true,
    mustFill: true,
    section: 'Contractor',
    span: 3,
    optionsFrom: { resource: 'operations' },
    help: 'Tick every process they take on: a routing step offers them for each',
  },
  { name: 'notes', label: 'Notes', type: 'textarea', section: 'Contractor', span: 3, rows: 2, placeholder: 'Team of 6, works the night shift' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on routings', section: 'Contractor' },
]
