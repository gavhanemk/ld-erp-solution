'use client'

import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * Loss reasons (docs/16 Phase 2): why fabric or pieces were lost, damaged or
 * short, and who bears it. Picked when a roll is damaged on a lay, a short on
 * a roll is settled, or an end-bit is declared waste. Recorded only: no money
 * moves from it.
 */
interface LossReason {
  id: string
  name: string
  paidBy: 'SUPPLIER' | 'CONTRACTOR' | 'VENDOR' | 'US'
  appliesTo: 'FABRIC' | 'PIECES' | 'BOTH'
  sortOrder: number
  isActive: boolean
}

const PAID_BY: Record<LossReason['paidBy'], string> = {
  SUPPLIER: 'The supplier',
  CONTRACTOR: 'The contractor',
  VENDOR: 'The outside unit',
  US: 'Us',
}
const APPLIES_TO: Record<LossReason['appliesTo'], string> = { FABRIC: 'Fabric', PIECES: 'Pieces', BOTH: 'Fabric and pieces' }

const columns: Column<LossReason>[] = [
  { key: 'name', header: 'Reason', sortable: true, className: 'font-medium' },
  { key: 'paidBy', header: 'Who bears it', render: (r) => PAID_BY[r.paidBy] },
  { key: 'appliesTo', header: 'For', render: (r) => APPLIES_TO[r.appliesTo] },
  { key: 'sortOrder', header: 'Order', sortable: true, className: 'text-right tabular-nums w-20' },
  { key: 'isActive', header: 'Status', render: (r) => <ActiveBadge isActive={r.isActive} /> },
]

const formFields: FormField[] = [
  { name: 'name', label: 'Reason', required: true, placeholder: 'Weaving flaw' },
  {
    name: 'paidBy',
    label: 'Who bears it',
    type: 'select',
    required: true,
    options: Object.entries(PAID_BY).map(([value, label]) => ({ value, label })),
    help: 'Whose account a loss for this reason goes against in the reports.',
  },
  {
    name: 'appliesTo',
    label: 'For',
    type: 'select',
    options: Object.entries(APPLIES_TO).map(([value, label]) => ({ value, label })),
    help: 'Offered for fabric (rolls), for pieces on the floor, or both.',
  },
  { name: 'sortOrder', label: 'Order in lists', type: 'number', placeholder: '0' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered when a loss is recorded' },
]

export default function LossReasonsPage() {
  return (
    <MasterTable<LossReason>
      title="Loss Reasons"
      entityName="Loss reason"
      resource="loss-reasons"
      columns={columns}
      formFields={formFields}
      defaultSort="sortOrder"
      allowDelete
      searchPlaceholder="Search reasons..."
      emptyMessage="No loss reasons yet. Add why fabric or pieces get lost — a weaving flaw, a cutting error — and who bears each."
    />
  )
}
