'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { RATE_BASES } from '@/components/masters/processFormFields'
import { RoutingMastersTabs } from '@/components/masters/RoutingMastersTabs'
import { formatDate } from '@/lib/utils'

/**
 * Job work rates: what a process pays an outside unit — any job worker or one,
 * for any goods or one style or category, from a date. A new job work order
 * takes the most particular line in force on its date, and with none the
 * process's own outside rate, so a process paid one rate needs no line here.
 * Two lines for exactly the same thing are never in force on the same day.
 */
interface RateLine {
  id: string
  operationId: string
  operation: { id: string; code: string; name: string } | null
  jobWorkerId: string | null
  jobWorker: { id: string; code: string; name: string } | null
  styleId: string | null
  style: { id: string; code: string; name: string } | null
  itemCategoryId: string | null
  itemCategory: { id: string; name: string } | null
  basis: (typeof RATE_BASES)[number]['value']
  rate: string | number
  lossNormPct: string | number | null
  turnaroundDays: number | null
  effectiveFrom: string
  effectiveTo: string | null
  isActive: boolean
}

const basisOf = Object.fromEntries(RATE_BASES.map((b) => [b.value, b]))

const dash = <span className="text-muted-foreground">—</span>
const muted = (text: string) => <span className="text-muted-foreground">{text}</span>
const rupees = (v: string | number) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
// The server sends a full timestamp; a date box only takes the day.
const dayOf = (v: unknown) => (v ? String(v).slice(0, 10) : '')

const columns: Column<RateLine>[] = [
  { key: 'operation', header: 'Process', className: 'font-medium', render: (r) => r.operation?.name ?? dash },
  { key: 'jobWorker', header: 'Job worker', render: (r) => r.jobWorker?.name ?? muted('Any job worker') },
  {
    key: 'goods',
    header: 'Style / category',
    render: (r) =>
      r.style ? (
        <span>
          {r.style.name} <span className="text-muted-foreground font-mono text-xs">{r.style.code}</span>
        </span>
      ) : r.itemCategory ? (
        r.itemCategory.name
      ) : (
        muted('Any goods')
      ),
  },
  {
    key: 'rate',
    header: 'Rate',
    align: 'right',
    sortable: true,
    render: (r) => (
      <span className="whitespace-nowrap tabular-nums">
        {rupees(r.rate)} <span className="text-muted-foreground text-xs">{basisOf[r.basis]?.each}</span>
      </span>
    ),
  },
  {
    key: 'lossNormPct',
    header: 'Loss %',
    align: 'right',
    render: (r) =>
      r.lossNormPct == null ? (
        <span className="text-muted-foreground text-xs" title="The process's own, or the default in Settings → Preferences">
          Process&apos;s
        </span>
      ) : (
        <span className="tabular-nums">{Number(r.lossNormPct)}%</span>
      ),
  },
  {
    key: 'turnaroundDays',
    header: 'Turnaround',
    align: 'right',
    render: (r) => (r.turnaroundDays == null ? dash : <span className="whitespace-nowrap">{r.turnaroundDays} {r.turnaroundDays === 1 ? 'day' : 'days'}</span>),
  },
  { key: 'effectiveFrom', header: 'From', sortable: true, className: 'whitespace-nowrap', render: (r) => formatDate(r.effectiveFrom) },
  { key: 'effectiveTo', header: 'To', className: 'whitespace-nowrap', render: (r) => (r.effectiveTo ? formatDate(r.effectiveTo) : muted('No end')) },
  { key: 'isActive', header: 'Status', render: (r) => <ActiveBadge isActive={r.isActive} /> },
]

const formFields: FormField[] = [
  {
    name: 'operationId',
    label: 'Process',
    type: 'select',
    required: true,
    section: 'What it is for',
    optionsFrom: { resource: 'operations' },
  },
  {
    name: 'jobWorkerId',
    label: 'Job worker',
    type: 'select',
    section: 'What it is for',
    // Suppliers marked "Job worker" only.
    optionsFrom: { resource: 'suppliers', params: { isJobWorker: 'true' }, filter: (row) => row.isJobWorker === true },
    noneLabel: 'Any job worker',
    nullWhenEmpty: true,
  },
  // A line is for one style or one category, never both: picking one clears the other.
  {
    name: 'styleId',
    label: 'Style',
    type: 'select',
    section: 'What it is for',
    optionsFrom: { resource: 'styles' },
    noneLabel: 'Any style',
    nullWhenEmpty: true,
    resets: ['itemCategoryId'],
    resetsWhen: (_before, after) => Boolean(after.styleId),
  },
  {
    name: 'itemCategoryId',
    label: 'Category',
    type: 'select',
    section: 'What it is for',
    // What goods are filed under; the expense heads' categories are not goods.
    optionsFrom: { resource: 'item-categories', filter: (row) => row.itemGroup !== 'EXPENSES' },
    noneLabel: 'Any category',
    nullWhenEmpty: true,
    resets: ['styleId'],
    resetsWhen: (_before, after) => Boolean(after.itemCategoryId),
    help: 'A line is for a style or a category, not both',
  },
  {
    name: 'basis',
    label: 'How it is paid',
    type: 'select',
    required: true,
    section: 'Rate',
    options: RATE_BASES.map((b) => ({ value: b.value, label: b.label })),
    valueForNew: 'PER_PIECE',
  },
  {
    name: 'rate',
    label: 'Rate (₹)',
    labelFor: (v) => (basisOf[String(v.basis)] ? `Rate (₹ ${basisOf[String(v.basis)].each})` : 'Rate (₹)'),
    type: 'number',
    required: true,
    mustFill: true,
    section: 'Rate',
    placeholder: '12',
    max: 999999,
  },
  {
    name: 'lossNormPct',
    label: 'Process loss allowed (%)',
    type: 'number',
    section: 'Rate',
    placeholder: '1',
    max: 100,
    nullWhenEmpty: true,
    help: "Blank: the process's own",
  },
  {
    name: 'turnaroundDays',
    label: 'Turnaround (days)',
    type: 'number',
    section: 'Rate',
    placeholder: '7',
    max: 365,
    nullWhenEmpty: true,
    help: 'How long they usually take to send it back',
  },
  {
    name: 'effectiveFrom',
    label: 'From',
    type: 'date',
    required: true,
    section: 'Rate',
    initial: (r) => dayOf(r.effectiveFrom),
  },
  {
    name: 'effectiveTo',
    label: 'To',
    type: 'date',
    section: 'Rate',
    nullWhenEmpty: true,
    initial: (r) => dayOf(r.effectiveTo),
    help: 'Blank: no end',
  },
  // Not stored, and never ticked when a line opens: said only when the server finds the older line.
  {
    name: 'endPrevious',
    label: 'Older line',
    type: 'checkbox',
    placeholder: 'End the older line',
    section: 'Rate',
    span: 2,
    help: 'Only needed when another line for the same process, job worker and goods is still running: it ends that one the day before this one starts',
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Used on new job work orders', section: 'Rate' },
]

export default function JobWorkRatesPage() {
  return (
    <>
      <RoutingMastersTabs />
      <MasterTable<RateLine>
        title="Job work rates"
        entityName="Rate Line"
        resource="job-work-rates"
        columns={columns}
        formFields={formFields}
        formColumns={4}
        defaultSort="effectiveFrom"
        searchPlaceholder="Search process, job worker, style or category..."
        emptyMessage="No rate lines yet. Without one, a job work order takes the process's own outside rate."
      />
    </>
  )
}
