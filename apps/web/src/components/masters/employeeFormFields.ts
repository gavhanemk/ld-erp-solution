import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * An employee as Masters → Employees asks for it (24 Dec 2026, the owner: "make Issued by a dropdown, from a
 * list under Masters"): who hands floor pieces over and who counts them in. Shared so the floor's windows add
 * one exactly as the master does, without leaving the window. The pay and bank details are left to HR.
 */

export const employeeFormFields: FormField[] = [
  { name: 'employeeCode', label: 'Code', generated: true },
  { name: 'name', label: 'Name', required: true, placeholder: 'Ravi Kumar', span: 2 },
  {
    name: 'departmentId',
    label: 'Department',
    type: 'select',
    required: true,
    optionsFrom: { resource: 'departments' },
  },
  { name: 'designation', label: 'Designation', placeholder: 'Floor supervisor' },
  { name: 'phone', label: 'Phone', placeholder: '+91 98765 43210' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on the floor’s windows' },
]
