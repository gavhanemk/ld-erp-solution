'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
// The form is shared with Job Work In's Transport, which adds one on the spot.
import { transporterFormFields as formFields } from '@/components/masters/transporterFormFields'

/**
 * Transporters (5 Dec 2026): who brings goods in — a lorry company, a tempo
 * owner. Picked on Job Work In's Transport, and added from there when a new
 * one turns up at the gate.
 */
interface Transporter {
  id: string
  code: string
  name: string
  gstin: string | null
  contactPerson: string | null
  phone: string | null
  notes: string | null
  isActive: boolean
  _count?: { customerGrns: number }
}

const dash = <span className="text-muted-foreground">—</span>

const columns: Column<Transporter>[] = [
  { key: 'code', header: 'Code', sortable: true, className: 'whitespace-nowrap font-mono text-xs text-primary' },
  { key: 'name', header: 'Transporter', sortable: true, className: 'font-medium' },
  { key: 'gstin', header: 'GSTIN / Transporter ID', render: (t) => (t.gstin ? <span className="font-mono text-xs">{t.gstin}</span> : dash) },
  { key: 'contactPerson', header: 'Contact person', render: (t) => t.contactPerson ?? dash },
  { key: 'phone', header: 'Phone', render: (t) => t.phone ?? dash },
  {
    key: 'receipts',
    header: 'Receipts',
    align: 'right',
    render: (t) => (t._count?.customerGrns ? <span title="Job Work In receipts that name them">{t._count.customerGrns}</span> : dash),
  },
  { key: 'isActive', header: 'Status', render: (t) => <ActiveBadge isActive={t.isActive} /> },
]

export default function TransportersPage() {
  return (
    <MasterTable<Transporter>
      title="Transporters"
      entityName="Transporter"
      resource="transporters"
      columns={columns}
      formFields={formFields}
      defaultSort="name"
      allowDelete
      deleteRefusedHint="Receipts have to keep saying who brought the goods. Deactivate it instead: it stays on past receipts but is no longer offered."
      searchPlaceholder="Search name, code, GSTIN, phone or contact..."
      emptyMessage="No transporters yet. Add the lorry companies and tempo owners who bring goods in, or add one straight from Job Work In."
    />
  )
}
