'use client'

import { ActiveBadge, MasterTable, type Column, type FilterDef } from '@/components/masters/MasterTable'
import { employeeFormFields as formFields } from '@/components/masters/employeeFormFields'

/**
 * Employees (24 Dec 2026): who hands pieces over on the floor and who counts them in, picked on the send and
 * count-in windows instead of typed each time. The same list HR will use; switched off rather than deleted.
 */
interface Employee {
  id: string
  employeeCode: string
  name: string
  designation: string | null
  phone: string | null
  department?: { id: string; name: string } | null
  isActive: boolean
}

const dash = <span className="text-muted-foreground">—</span>

const columns: Column<Employee>[] = [
  { key: 'employeeCode', header: 'Code', sortable: true, className: 'whitespace-nowrap font-mono text-xs text-primary' },
  { key: 'name', header: 'Name', sortable: true, className: 'font-medium' },
  { key: 'department', header: 'Department', render: (e) => e.department?.name ?? dash },
  { key: 'designation', header: 'Designation', render: (e) => e.designation ?? dash },
  { key: 'phone', header: 'Phone', render: (e) => e.phone ?? dash },
  { key: 'isActive', header: 'Status', render: (e) => <ActiveBadge isActive={e.isActive} /> },
]

const filterDefs: FilterDef[] = []

export default function EmployeesPage() {
  return (
    <MasterTable<Employee>
      title="Employees"
      entityName="Employee"
      resource="employees"
      columns={columns}
      formFields={formFields}
      formColumns={3}
      filterDefs={filterDefs}
      defaultSort="name"
      searchPlaceholder="Search name, code, phone or designation..."
      emptyMessage="No employees yet. Add the people who hand pieces over on the floor and who count them in."
    />
  )
}
