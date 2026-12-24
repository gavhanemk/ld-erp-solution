'use client'

import { useEffect, useState } from 'react'
import { api, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { employeeFormFields } from '@/components/masters/employeeFormFields'

interface Employee {
  id: string
  employeeCode: string
  name: string
  designation: string | null
  department: { name: string } | null
}

/**
 * Who hands pieces over, or who counts them in (24 Dec 2026, the owner: "make Issued by a dropdown, from a list
 * under Masters, so nobody types the name again and again"). Picked from Masters → Employees, read with the
 * floor's own permission; someone new is added there without leaving the window. The logged-in user is kept
 * apart from this by the server.
 */
export function EmployeeField({
  label,
  value,
  onChange,
  placeholder = 'Pick who',
  ariaLabel,
}: {
  label: string
  /** The employee's id, or '' for nobody named. */
  value: string
  onChange: (employeeId: string) => void
  placeholder?: string
  ariaLabel?: string
}) {
  const [people, setPeople] = useState<Employee[]>([])
  const [adding, setAdding] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: Employee[] }>('/production/employees')
      .then((r) => alive && setPeople(r.data))
      .catch(() => alive && setPeople([]))
    return () => {
      alive = false
    }
  }, [])

  return (
    <>
    <label className="block">
      <span className="form-label">{label}</span>
      <SmartSelect
        className="form-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel ?? label}
        createNoun="employee"
        onCreate={can('masters', 'create') ? (typed) => setAdding(typed) : undefined}
      >
        <option value="">{people.length ? placeholder : 'No one in Masters → Employees yet'}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id} data-sub={[p.designation, p.department?.name, p.employeeCode].filter(Boolean).join(' · ')}>
            {p.name}
          </option>
        ))}
      </SmartSelect>
    </label>
      {/* Outside the label, so a click in the form does not reach the box behind it. */}
      {adding !== null && (
        <MasterQuickDialog<Employee & { isActive: boolean }>
          resource="employees"
          fields={employeeFormFields}
          title="Employee"
          columns={3}
          typed={adding}
          onClose={() => setAdding(null)}
          onDone={(e) => {
            // Saved in Masters → Employees: in the list, and picked here.
            setPeople((list) => [...list.filter((x) => x.id !== e.id), { id: e.id, employeeCode: e.employeeCode, name: e.name, designation: e.designation ?? null, department: e.department ?? null }].sort((a, b) => a.name.localeCompare(b.name)))
            onChange(e.id)
          }}
        />
      )}
    </>
  )
}
