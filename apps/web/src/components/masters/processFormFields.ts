import { createElement } from 'react'
import type { FormField } from '@/components/masters/MasterFormDialog'
import { ProcessFieldsEditor } from '@/components/masters/ProcessFieldsEditor'

/*
 * The process form, shared by Routing Masters → Processes and by "Add new
 * process" on a routing, so a process added from either has the same fields.
 */

export const PROCESS_KINDS: Array<{ value: 'CUTTING' | 'STITCHING' | 'FINISHING' | 'QC' | 'PACKING' | 'OTHER'; label: string; help: string }> = [
  { value: 'CUTTING', label: 'Cutting', help: 'Makes the pieces and ties them into bundles. Every route starts here.' },
  { value: 'STITCHING', label: 'Stitching', help: 'Counted as stitched on the order.' },
  { value: 'FINISHING', label: 'Finishing', help: 'Thread cutting, pressing, tagging.' },
  { value: 'QC', label: 'Check', help: 'Passes or fails pieces; failed ones go to rework, B-grade or write-off.' },
  { value: 'PACKING', label: 'Packing', help: 'Usually the last step before finished goods.' },
  { value: 'OTHER', label: 'Other process', help: 'Fusing, embroidery, washing, printing, kaj button…' },
]

/** What a job worker sends back for this process. */
export const JOB_WORK_MODES: Array<{ value: 'SAME_ITEM' | 'CONVERTS'; label: string }> = [
  { value: 'SAME_ITEM', label: 'The same item, one step on' },
  { value: 'CONVERTS', label: 'Something else made from it (e.g. fabric → cut sets)' },
]

/**
 * How a job worker is paid, shared by the process form and the job work rate
 * card. `each` is how a rate reads in a list: ₹12.00 a piece.
 */
export const RATE_BASES: Array<{ value: 'PER_PIECE' | 'PER_DOZEN' | 'PER_METRE' | 'PER_KG' | 'LUMP_SUM' | 'PER_1000_STITCHES'; label: string; each: string }> = [
  { value: 'PER_PIECE', label: 'Per piece', each: 'a piece' },
  { value: 'PER_DOZEN', label: 'Per dozen', each: 'a dozen' },
  { value: 'PER_METRE', label: 'Per metre', each: 'a metre' },
  { value: 'PER_KG', label: 'Per kg', each: 'a kg' },
  { value: 'PER_1000_STITCHES', label: 'Per 1,000 stitches', each: 'per 1,000 stitches' },
  { value: 'LUMP_SUM', label: 'Lump sum', each: 'lump sum' },
]

export const processFormFields: FormField[] = [
  { name: 'code', label: 'Code', required: true, placeholder: 'OP-WSH', section: 'Process' },
  { name: 'name', label: 'Name', required: true, placeholder: 'Washing', section: 'Process', span: 2 },
  {
    name: 'departmentId',
    label: 'Department',
    type: 'select',
    required: true,
    section: 'Process',
    optionsFrom: { resource: 'departments' },
    help: 'The department whose people do it, or who send it out',
  },
  {
    name: 'kind',
    label: 'Kind',
    type: 'select',
    required: true,
    section: 'How it is recorded',
    options: PROCESS_KINDS.map((k) => ({ value: k.value, label: k.label })),
    liveHelp: (v) => PROCESS_KINDS.find((k) => k.value === v)?.help ?? 'Decides how its work is recorded on the floor',
  },
  {
    name: 'defaultExecution',
    label: 'Usually done',
    type: 'select',
    required: true,
    section: 'How it is recorded',
    options: [
      { value: 'IN_HOUSE', label: 'On our own floor' },
      { value: 'OUTSOURCED', label: 'At an outside unit' },
    ],
    help: 'A routing step can say otherwise',
  },
  { name: 'smv', label: 'Standard minutes (SMV)', type: 'number', section: 'How it is recorded', placeholder: '12.5', min: 0, max: 999 },
  { name: 'jobWorkRate', label: 'Outside rate per piece (₹)', type: 'number', section: 'How it is recorded', placeholder: '6', min: 0, help: 'What a unit is usually paid; a job work order can agree another' },
  { name: 'sortOrder', label: 'Step order', type: 'number', section: 'How it is recorded', placeholder: '10', min: 0, max: 999, help: 'Where it comes in a routing: lower comes first (Cutting before Stitching). Lists and the routing Excel follow it' },
  /*
   * What a job work order for this process starts with when it goes to an
   * outside unit. Shown for every process, not only those usually sent out: a
   * routing step can send out one that is usually done on our floor.
   */
  {
    name: 'jobWorkMode',
    label: 'What comes back',
    type: 'select',
    section: 'Job work',
    span: 2,
    options: JOB_WORK_MODES,
    valueForNew: 'SAME_ITEM',
    help: 'When it goes to an outside unit: the goods sent, or what they make from them',
  },
  {
    name: 'defaultRateBasis',
    label: 'How it is paid',
    type: 'select',
    section: 'Job work',
    options: RATE_BASES.map((b) => ({ value: b.value, label: b.label })),
    valueForNew: 'PER_PIECE',
    help: 'A rate line or the order can say otherwise',
  },
  {
    name: 'defaultLossNormPct',
    label: 'Process loss allowed (%)',
    type: 'number',
    section: 'Job work',
    placeholder: '1',
    min: 0,
    max: 100,
    nullWhenEmpty: true,
    help: "Of what goes out, in its own unit (metres, pieces): end bits, shrinkage. Loss above it is marked excess loss, for the job worker's bill. Blank: the default in Settings → Preferences",
  },
  {
    name: 'jobWorkSac',
    label: "SAC on the job worker's bill",
    section: 'Job work',
    placeholder: '9988',
    nullWhenEmpty: true,
    help: 'Blank: 9988, job work on goods of others',
  },
  {
    name: 'jobWorkExpenseItemId',
    label: 'Expense head for their bills',
    type: 'select',
    section: 'Job work',
    // The expense heads: items filed under Expenses, as Masters → Expense Heads lists them.
    optionsFrom: { resource: 'items', params: { group: 'EXPENSES' } },
    noneLabel: 'Job Work Charges (the usual head)',
    nullWhenEmpty: true,
  },
  {
    name: 'inspectionRequired',
    label: 'Inspection',
    type: 'checkbox',
    placeholder: 'Inspect what comes back',
    section: 'Job work',
    checkedForNew: true,
  },
  {
    name: 'inspectionChecks',
    label: 'What the inspector checks',
    type: 'tags',
    section: 'Job work',
    span: 2,
    placeholder: 'Position, Colour, Thread trimming',
    // Kept while inspection is off, so ticking it again brings the list back.
    showIf: (v) => Boolean(v.inspectionRequired),
    sendWhenHidden: () => true,
    help: 'Separate each with a comma; up to 20',
  },
  {
    name: 'normalTurnaroundDays',
    label: 'Normal turnaround (days)',
    type: 'number',
    section: 'How it is recorded',
    placeholder: '3',
    min: 0,
    max: 365,
    nullWhenEmpty: true,
    help: 'Days a bundle normally spends here on our floor; the Turnaround report calls it late after that. Blank: the days-held setting (Settings → Preferences). At an outside unit, the job work order’s due date',
  },
  {
    name: 'worksInLots',
    label: 'Lots',
    type: 'checkbox',
    placeholder: 'Bundles go through it in lots (wash lots)',
    section: 'How it is recorded',
    help: 'Its stage then offers Start wash lot: the bundles washed together, each counted out under its own sticker',
  },
  /*
   * What the floor records at this process besides the counts (docs/16 R31):
   * asked on the stage forms and phones, kept with each entry as it read then.
   */
  {
    name: 'captureFields',
    label: 'Fields recorded at this process',
    type: 'custom',
    section: 'Fields recorded at this process',
    render: ({ value, onChange, record }) => createElement(ProcessFieldsEditor, { value, onChange, saved: record?.captureFields ?? null }),
  },
  { name: 'instructions', label: 'Standing instructions', type: 'textarea', section: 'Instructions', rows: 2, placeholder: 'Check shade against the approved swatch before washing' },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Offered on routings', section: 'Instructions' },
]
