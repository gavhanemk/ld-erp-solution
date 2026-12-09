'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
// The form is shared with the sales quotation and order, which add one on the spot.
import { salespersonFormFields as formFields } from '@/components/masters/salespersonFormFields'

/**
 * Salespersons (9 Dec 2026): who takes an order. Picked on a sales quotation
 * and order, and added or changed from there. The documents keep the name.
 */
interface Salesperson {
  id: string
  code: string
  name: string
  phone: string | null
  email: string | null
  notes: string | null
  isActive: boolean
}

const dash = <span className="text-muted-foreground">—</span>

const columns: Column<Salesperson>[] = [
  { key: 'code', header: 'Code', sortable: true, className: 'whitespace-nowrap font-mono text-xs text-primary' },
  { key: 'name', header: 'Salesperson', sortable: true, className: 'font-medium' },
  { key: 'phone', header: 'Phone', render: (s) => s.phone ?? dash },
  { key: 'email', header: 'Email', render: (s) => s.email ?? dash },
  { key: 'notes', header: 'Notes', render: (s) => (s.notes ? <span className="text-xs text-muted-foreground">{s.notes}</span> : dash) },
  { key: 'isActive', header: 'Status', render: (s) => <ActiveBadge isActive={s.isActive} /> },
]

export default function SalespersonsPage() {
  return (
    <MasterTable<Salesperson>
      title="Salespersons"
      entityName="Salesperson"
      resource="salespersons"
      columns={columns}
      formFields={formFields}
      defaultSort="name"
      allowDelete
      searchPlaceholder="Search name, code, phone or email..."
      emptyMessage="No salespersons yet. Add the people who take orders, or add one straight from a quotation or sales order."
    />
  )
}
