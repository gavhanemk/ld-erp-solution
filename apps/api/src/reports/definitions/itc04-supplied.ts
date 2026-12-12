import type { ReportDefinition } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import { itemLabel, round2 } from './shared'
import { rupees } from './inventory-shared'
import { party, periodFilter, periodOf, uqcOf } from './itc04-shared'
import { jobWorkThresholds } from '../../services/jobWork/thresholds'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * ITC-04, Table 5C: our own inputs sent to a job worker and then supplied from
 * the job worker's premises (section 143(1)(b)) — today, process loss (scrap or
 * waste) sold at the unit on our own invoice (docs/15 §18, Phase 7; R51).
 * Scrap the job worker sold on their own invoice is theirs to declare, and is
 * not here. One row per sale, against the challan the goods first went out on.
 */
export const itc04Supplied: ReportDefinition = {
  id: 'itc04-supplied',
  module: 'inventory',
  title: 'ITC-04 Table 5C: Supplied from the Job Worker’s Premises',
  description:
    'For the GST return ITC-04: our own inputs supplied straight from a job worker’s premises in the period — process loss sold at the unit on our invoice — against the challan they first went out on, in the form’s order.',
  filters: [periodFilter],
  columns: [
    { key: 'jwGstin', label: 'GSTIN of Job Worker', type: 'text', width: 18 },
    { key: 'jwState', label: 'State (if Unregistered)', type: 'text', width: 20 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'invoiceNo', label: 'Invoice No.', type: 'text', width: 16 },
    { key: 'invoiceDate', label: 'Invoice Date', type: 'date', width: 13 },
    { key: 'originalChallan', label: 'Original Challan No.', type: 'text', width: 18 },
    { key: 'originalDate', label: 'Original Challan Date', type: 'date', width: 13 },
    { key: 'description', label: 'Description of Goods', type: 'text', width: 30 },
    { key: 'uqc', label: 'UQC', type: 'text', width: 7 },
    { key: 'qty', label: 'Quantity', type: 'qty', total: 'none' },
    { key: 'value', label: 'Taxable Value', type: 'money', total: 'sum' },
    { key: 'ourReceipt', label: 'Our Receipt', type: 'text', width: 16 },
    { key: 'check', label: 'To Check', type: 'text', width: 28 },
  ],

  async run({ tx, params, rowCap }) {
    const period = periodOf(params, (await jobWorkThresholds()).itc04HalfYearly)
    const sales = await tx.jobWorkScrap.findMany({
      where: { disposal: 'SOLD_BY_US', cancelledAt: null, invoiceDate: { gte: period.from, lte: period.to }, returnLine: { challanLine: { ownership: 'OWNED' } } },
      orderBy: [{ invoiceDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        qty: true,
        invoiceNo: true,
        invoiceDate: true,
        value: true,
        returnLine: {
          select: {
            jobWorkReturn: { select: { returnNumber: true } },
            challanLine: {
              select: {
                item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
                // The first challan: ours, or the original behind an onward one.
                sources: { select: { parentLine: { select: { challan: { select: { challanNumber: true, challanDate: true } } } } }, take: 1 },
                challan: { select: { challanNumber: true, challanDate: true, fromJobWorkerId: true, jobWorker: { select: { name: true, gstin: true, state: true, stateCode: true } } } },
              },
            },
          },
        },
      },
    })
    const all = sales.map((s) => {
      const cl = s.returnLine.challanLine
      const p = party(cl.challan.jobWorker)
      const original = cl.challan.fromJobWorkerId && cl.sources[0] ? cl.sources[0].parentLine.challan : cl.challan
      return {
        jwGstin: p.gstin ?? '',
        jwState: p.stateLabel,
        jobWorker: p.name,
        invoiceNo: s.invoiceNo ?? '',
        invoiceDate: s.invoiceDate,
        originalChallan: original.challanNumber,
        originalDate: original.challanDate,
        description: itemLabel(cl.item.name, cl.item),
        uqc: uqcOf(cl.item.uom?.symbol),
        qty: r3(Number(s.qty)),
        value: s.value == null ? null : round2(Number(s.value)),
        ourReceipt: s.returnLine.jobWorkReturn.returnNumber,
        check: [!p.gstin && !p.stateLabel ? 'Job worker has no GSTIN or state' : '', cl.challan.fromJobWorkerId ? 'Sent on between job workers: check the original challan' : ''].filter(Boolean).join('; '),
      }
    })
    const value = round2(all.reduce((t, r) => t + (r.value ?? 0), 0))
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${period.label}: ${all.length} ${all.length === 1 ? 'sale' : 'sales'} from job workers’ premises for Table 5C, ${rupees(value)}.` : `${period.label}: nothing of ours was supplied from a job worker’s premises — Table 5C is empty.`,
        kpis: [{ label: 'Taxable value', value: all.length ? value : null, format: 'money', basis: 'on our invoices' }],
        exceptions: [],
        panels: [],
        insights: [period.kind === 'FY' ? `The yearly return for ${period.label} is due by ${period.due}.` : `The half-yearly return for ${period.label} is due by ${period.due}.`],
        caveats: [
          'Process loss (scrap or waste) sold at the job worker’s unit on our own invoice, as recorded on the receipt (Job Work Out → the order → Scrap from process loss).',
          'Sold by a registered job worker on their own invoice, paying the tax, it is theirs, and not here (section 143(5)).',
          "Only our own inputs; a customer's material is theirs to declare.",
          'The CA confirms Table 5C before the first filing.',
        ],
      },
    }
  },
}
