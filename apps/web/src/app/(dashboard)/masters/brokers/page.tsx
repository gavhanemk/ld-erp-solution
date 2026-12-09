'use client'

import { useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { ActiveBadge, MasterTable, type Column, type FilterDef } from '@/components/masters/MasterTable'
import { brokerFormFields as formFields } from '@/components/masters/brokerFormFields'
import { ImportBrokersDialog } from '@/components/masters/ImportBrokersDialog'
import { stateName } from '@/lib/gstStates'

/**
 * Commission agents.
 *
 * LD runs eleven of them plus "SELF" for direct sales, pays brokerage on the
 * invoice value and deducts TDS under section 194H. That is real money leaving
 * the business, so it needs a record rather than a note in somebody's diary.
 */
interface Broker {
  id: string
  code: string
  name: string
  phone: string | null
  email: string | null
  gstin: string | null
  pan: string | null
  city: string | null
  state: string | null
  stateCode: string | null
  brokeragePercent: string | number
  tdsSection: string | null
  tdsRate: string | number | null
  isActive: boolean
  _count?: { customers: number }
}

const columns: Column<Broker>[] = [
  { key: 'code', header: 'Code', sortable: true, className: 'font-mono text-xs text-teal-400 whitespace-nowrap' },
  { key: 'name', header: 'Agent', sortable: true, className: 'font-medium' },
  {
    key: 'brokeragePercent',
    header: 'Brokerage',
    align: 'right',
    sortable: true,
    render: (b) => <span className="font-semibold">{Number(b.brokeragePercent)}%</span>,
  },
  {
    key: 'tds',
    header: 'TDS',
    render: (b) =>
      b.tdsSection ? (
        <span className="text-xs whitespace-nowrap">
          {b.tdsSection}
          {b.tdsRate != null && ` @ ${Number(b.tdsRate)}%`}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    key: 'contact',
    header: 'Contact',
    render: (b) => (
      <div className="text-xs">
        {b.phone && <div>{b.phone}</div>}
        {b.email && <div className="text-muted-foreground">{b.email}</div>}
        {!b.phone && !b.email && <span className="text-muted-foreground">—</span>}
      </div>
    ),
  },
  {
    key: 'location',
    header: 'Location',
    render: (b) =>
      [b.city, b.state ?? (b.stateCode ? stateName(b.stateCode) : null)].filter(Boolean).join(', ') || (
        <span className="text-muted-foreground">—</span>
      ),
  },
  { key: 'gstin', header: 'GSTIN', className: 'font-mono text-xs text-muted-foreground' },
  {
    key: 'customers',
    header: 'Customers',
    align: 'right',
    render: (b) =>
      b._count?.customers ? (
        <span>{b._count.customers}</span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  { key: 'isActive', header: 'Status', render: (b) => <ActiveBadge isActive={b.isActive} /> },
]


/*
 * Where the agent is, what they are paid, their TDS, GST, and whether any
 * customer comes through them. Each counts what it would leave.
 */
const filterDefs: FilterDef[] = [
  {
    key: 'stateCode',
    label: 'State',
    facet: 'stateCode',
    valuesFromFacet: true,
    valueLabel: stateName,
    sortValues: (a, b) => stateName(a).localeCompare(stateName(b)),
    noneLabel: 'Not set',
  },
  { key: 'city', label: 'City', facet: 'city', valuesFromFacet: true, noneLabel: 'Not set' },
  {
    key: 'brokeragePercent',
    label: 'Brokerage',
    facet: 'brokeragePercent',
    valuesFromFacet: true,
    sortValues: (a, b) => Number(a) - Number(b),
    valueLabel: (v) => `${Number(v)}%`,
  },
  { key: 'tdsSection', label: 'TDS', facet: 'tdsSection', valuesFromFacet: true, noneLabel: 'No TDS' },
  {
    key: 'gst',
    label: 'GST',
    facet: 'gst',
    options: [
      { value: 'registered', label: 'Registered' },
      { value: 'unregistered', label: 'Unregistered' },
    ],
  },
  {
    key: 'customers',
    label: 'Customers',
    facet: 'customers',
    options: [
      { value: 'with', label: 'Bring customers' },
      { value: 'without', label: 'No customers yet' },
    ],
  },
]

export default function BrokersPage() {
  const [importing, setImporting] = useState(false)
  // Bumped after an import, so the list and its filter counts reload.
  const [refreshKey, setRefreshKey] = useState(0)

  return (
    <>
      <MasterTable<Broker>
        title="Agents & Brokers"
        entityName="Agent"
        resource="brokers"
        columns={columns}
        formFields={formFields}
        formColumns={4}
        formWide
        filterDefs={filterDefs}
        defaultSort="name"
        searchPlaceholder="Search name, code, phone, email, city..."
        emptyMessage="No agents yet. Add the people who bring you orders."
        refreshKey={refreshKey}
        exportable
        actions={
          <button type="button" className="btn-secondary" onClick={() => setImporting(true)}>
            <FileSpreadsheet size={16} /> Import
          </button>
        }
      />
      {importing && (
        <ImportBrokersDialog onClose={() => setImporting(false)} onImported={() => setRefreshKey((k) => k + 1)} />
      )}
    </>
  )
}
