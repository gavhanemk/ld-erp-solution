'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
// The form is shared with forms that add a store on the spot (Job Work In's Location).
import { WAREHOUSE_KIND_LABEL as KIND_LABEL, samplingOn, warehouseFormFields as formFields } from '@/components/masters/warehouseFormFields'

interface Warehouse {
  id: string
  code: string
  name: string
  address: string | null
  isActive: boolean
  /** GENERAL: bulk stock. SAMPLING: material bought for samples, kept apart from it. */
  purpose?: 'GENERAL' | 'SAMPLING'
  /** What kind of place it is, so its stock can be told apart by status. */
  kind?: string
  /** Set on a process's own floor. */
  departmentId?: string | null
}

const columns: Column<Warehouse>[] = [
  { key: 'code', header: 'Code', sortable: true, className: 'font-mono text-xs text-teal-400' },
  { key: 'name', header: 'Warehouse', sortable: true, className: 'font-medium' },
  {
    key: 'address',
    header: 'Address',
    render: (w) => (
      <span className="text-xs text-muted-foreground">
        {w.address || '—'}
      </span>
    ),
  },
  ...(samplingOn
    ? [
        {
          key: 'purpose',
          header: 'Holds',
          render: (w: Warehouse) =>
            w.purpose === 'SAMPLING' ? (
              <span className="badge-info">Sample material</span>
            ) : (
              <span className="text-xs text-muted-foreground">Bulk stock</span>
            ),
        } as Column<Warehouse>,
      ]
    : []),
  {
    key: 'kind',
    header: 'Kind',
    render: (w) => <span className="text-xs">{KIND_LABEL[w.kind ?? 'GENERAL'] ?? w.kind}</span>,
  },
  { key: 'isActive', header: 'Status', render: (w) => <ActiveBadge isActive={w.isActive} /> },
]

export default function WarehousesPage() {
  return (
    <MasterTable<Warehouse>
      title="Warehouses & Stores"
      entityName="Warehouse"
      resource="warehouses"
      columns={columns}
      formFields={formFields}
      defaultSort="name"
      allowDelete
      deleteRefusedHint="Its stock history has to keep saying where goods were. Deactivate it instead: it stays on past documents but is no longer offered."
      searchPlaceholder="Search warehouse name or code..."
      emptyMessage="No warehouses yet. Add your fabric store, trim store and finished goods store."
    />
  )
}
