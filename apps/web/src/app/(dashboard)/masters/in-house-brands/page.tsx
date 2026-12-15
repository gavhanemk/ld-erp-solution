'use client'

import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api'
import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import { inHouseBrandFormFields, OWN_KIND_LABEL } from '@/components/masters/brandFormFields'

type OwnKind = 'LD_COTTON_MILLS' | 'VHAGAR'

interface Brand {
  id: string
  name: string
  /** Short and unique: LD, ST, VH. New style codes of the brand start with it. */
  code?: string | null
  /** What its sales orders, quotations and MOs are numbered under: LDC-2627-0001. */
  docPrefix?: string | null
  type: OwnKind
  description?: string | null
  isActive: boolean
  /** The brand B2B and job work are booked under, and the one an order falls back to. */
  isDefault?: boolean
  /** Its profit centre in Accounts, made and kept in step with it. */
  costCentre?: { id: string; name: string; code: string | null } | null
  /** Where its finished goods come in by default. */
  defaultWarehouse?: { id: string; name: string } | null
  /** How many orders carry this brand. */
  _count?: { salesOrders?: number; manufacturingOrders?: number }
}

const KIND_LABEL = OWN_KIND_LABEL

/** A count, or a quiet dash for none, so the eye goes to what is in use. */
const used = (n: number | undefined) =>
  n ? <span className="tabular-nums">{n}</span> : <span className="text-muted-foreground">—</span>

const columns: Column<Brand>[] = [
  { key: 'code', header: 'Code', sortable: true, className: 'whitespace-nowrap font-mono text-xs text-teal-400' },
  {
    key: 'docPrefix',
    header: 'Numbered as',
    render: (b) => {
      const p = b.docPrefix || b.code
      return p ? <span className="whitespace-nowrap font-mono text-xs">{p}-2627-0001</span> : <span className="text-muted-foreground">—</span>
    },
  },
  {
    key: 'name',
    header: 'Brand',
    sortable: true,
    className: 'font-medium',
    render: (b) => (
      <span className="inline-flex items-center gap-2">
        {b.name}
        {b.isDefault && (
          <span className="badge-info whitespace-nowrap text-[10px]" title="B2B and job work are booked under it, and an order falls back to it">
            Default
          </span>
        )}
      </span>
    ),
  },
  {
    key: 'costCentre',
    header: 'Profit centre',
    render: (b) => <span className="text-xs">{b.costCentre?.name ?? <span className="text-muted-foreground">—</span>}</span>,
  },
  {
    key: 'type',
    header: 'Comes under',
    render: (b) => (
      <span className={b.type === 'VHAGAR' ? 'vhagar-accent text-xs font-bold' : 'text-muted-foreground text-xs'}>{KIND_LABEL[b.type] ?? b.type}</span>
    ),
  },
  {
    key: 'defaultWarehouse',
    header: 'FG store',
    render: (b) => <span className="text-xs">{b.defaultWarehouse?.name ?? <span className="text-muted-foreground">—</span>}</span>,
  },
  // What each brand is holding up, so nobody switches off a brand that live orders still print under.
  { key: 'salesOrders', header: 'Sales orders', align: 'right', render: (b) => used(b._count?.salesOrders) },
  { key: 'manufacturingOrders', header: 'Production orders', align: 'right', render: (b) => used(b._count?.manufacturingOrders) },
  { key: 'isActive', header: 'Status', render: (b) => <ActiveBadge isActive={b.isActive} /> },
]

/** The mill's own brands. Customers' brands made to their order are under Outside Brands. */
export default function InHouseBrandsPage() {
  // The parent company: the one legal company every brand is under.
  const [company, setCompany] = useState('')
  useEffect(() => {
    api
      .get<{ data: { name?: string | null; legalName?: string | null } }>('/masters/company')
      .then((r) => setCompany(r.data?.legalName || r.data?.name || ''))
      .catch(() => setCompany(''))
  }, [])

  // The company is filled in by the API: there is only ever one.
  const formFields = useMemo(() => inHouseBrandFormFields(company), [company])

  return (
    <MasterTable<Brand>
      title="In House Brands"
      entityName="In House Brand"
      resource="brands"
      filters={{ type: 'LD_COTTON_MILLS,VHAGAR' }}
      columns={columns}
      formFields={formFields}
      defaultSort="name"
      searchPlaceholder="Search brand name or code..."
      emptyMessage="No in-house brands yet. Add LD Cotton Mills, Stich Code and VHAGAR, and any brand of your own."
    />
  )
}
