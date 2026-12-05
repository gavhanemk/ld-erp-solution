import type { FormField } from '@/components/masters/MasterFormDialog'

/*
 * A warehouse or store as Masters → Warehouses & Stores asks for it. Shared
 * (4 Dec 2026) so a form that needs a store not on its list — Job Work In's
 * Location — adds one exactly as the master does, without leaving the form.
 */

/** What kind of place a store is: its stock is counted under this status. */
export const WAREHOUSE_KIND_LABEL: Record<string, string> = {
  GENERAL: 'General store',
  RAW_MATERIAL: 'Raw material',
  WIP: 'Work in progress (process floor)',
  FINISHED_GOODS: 'Finished goods',
  QC_HOLD: 'Held for QC',
  REJECTED: 'Rejected',
  SCRAP: 'Scrap',
  JOB_WORK: 'At a job worker',
  TRANSIT: 'In transit',
  SAMPLE: 'Samples',
}

/** A sample store is offered only where sampling is switched on. */
export const samplingOn = process.env.NEXT_PUBLIC_SAMPLING_ENABLED === 'true'

// companyId is filled in by the API — there is only one company per install.
export const warehouseFormFields: FormField[] = [
  { name: 'code', label: 'Warehouse Code', generated: true },
  { name: 'name', label: 'Warehouse Name', required: true, placeholder: 'Fabric Store' },
  { name: 'address', label: 'Address', type: 'textarea', span: 2 },
  {
    name: 'kind',
    label: 'Kind of store',
    type: 'select',
    // A sample store is set by what it holds; a process floor is always work in progress.
    options: Object.entries(WAREHOUSE_KIND_LABEL)
      .filter(([value]) => value !== 'SAMPLE' && value !== 'WIP')
      .map(([value, label]) => ({ value, label })),
    valueForNew: 'GENERAL',
    showIf: (v) => !v.departmentId && v.purpose !== 'SAMPLING',
    help: 'What its stock counts as in the stock reports: rejected and scrap stock is never offered as available. The store stays one place for every brand.',
  },
  ...(samplingOn
    ? [
        {
          name: 'purpose',
          label: 'What it holds',
          type: 'select',
          options: [
            { value: 'GENERAL', label: 'Bulk stock' },
            { value: 'SAMPLING', label: 'Sample material (a sample store)' },
          ],
          help: 'A sample store keeps what is bought for samples apart: only sample purchases are received into it and only Sampling issues from it. A store can change over only while it is empty.',
        } as FormField,
      ]
    : []),
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Available for stock movements' },
]
