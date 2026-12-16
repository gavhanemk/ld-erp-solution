'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * Measurement Parameters (owner, 15 Dec 2026): the points a sample's
 * Measurements part picks from — Chest ½, Length, Sleeve — each with the
 * garment types it is for, a default tolerance and unit, and how to measure
 * it. A sample keeps a point by its name, so changing or deleting one here
 * leaves every sample as it was.
 */
interface MeasurementParameter {
  id: string
  name: string
  garmentTypes: string[]
  tolerance: string | number | null
  unit: 'cm' | 'in'
  howToMeasure: string | null
  sortOrder: number
  isActive: boolean
}

const UNIT: Record<MeasurementParameter['unit'], string> = { cm: 'cm', in: 'inch' }

const columns: Column<MeasurementParameter>[] = [
  { key: 'name', header: 'Point', sortable: true, className: 'font-medium' },
  {
    key: 'garmentTypes',
    header: 'For',
    render: (r) => (r.garmentTypes.length ? r.garmentTypes.join(', ') : <span className="text-muted-foreground">All garments</span>),
  },
  {
    key: 'tolerance',
    header: 'Tolerance',
    className: 'tabular-nums',
    render: (r) => (r.tolerance === null || r.tolerance === '' ? '—' : `± ${Number(r.tolerance)} ${UNIT[r.unit]}`),
  },
  {
    key: 'howToMeasure',
    header: 'How to measure',
    render: (r) => <span className="block max-w-xs truncate">{r.howToMeasure || '—'}</span>,
  },
  { key: 'sortOrder', header: 'Order', sortable: true, className: 'text-right tabular-nums w-20' },
  { key: 'isActive', header: 'Status', render: (r) => <ActiveBadge isActive={r.isActive} /> },
]

const formFields: FormField[] = [
  { name: 'name', label: 'Point', required: true, placeholder: 'Chest ½' },
  {
    name: 'garmentTypes',
    label: 'For garment types',
    type: 'chips',
    optionsFrom: {
      resource: 'dropdown-values',
      valueKey: 'label',
      labelKey: 'label',
      params: { list: 'GARMENT_TYPE', sort: 'label', order: 'asc' },
    },
    help: 'None ticked = every garment. Garment types come from Masters → Dropdown Lists.',
  },
  {
    name: 'tolerance',
    label: 'Tolerance ±',
    type: 'number',
    max: 100,
    // Emptied on an edit, it is sent as none, not left as it was.
    nullWhenEmpty: true,
    placeholder: '1',
    help: 'Filled in when the point is picked on a sample; it can still be changed there.',
  },
  {
    name: 'unit',
    label: 'Unit',
    type: 'select',
    required: true,
    valueForNew: 'cm',
    options: [
      { value: 'cm', label: 'cm' },
      { value: 'in', label: 'inch' },
    ],
  },
  {
    name: 'howToMeasure',
    label: 'How to measure',
    type: 'textarea',
    nullWhenEmpty: true,
    placeholder: '1 cm below the armhole, side seam to side seam',
    help: 'Shown beside the point on a sample and printed on its tech pack.',
  },
  { name: 'sortOrder', label: 'Order in lists', type: 'number', placeholder: '0' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on samples' },
]

export default function MeasurementParametersPage() {
  return (
    <MasterTable<MeasurementParameter>
      title="Measurement Parameters"
      entityName="Measurement point"
      resource="measurement-parameters"
      columns={columns}
      formFields={formFields}
      defaultSort="sortOrder"
      allowDelete
      searchPlaceholder="Search points..."
      emptyMessage="No measurement points yet. Add the points your tech packs give — Chest ½, Length, Sleeve — so samples can pick them instead of typing them."
    />
  )
}
