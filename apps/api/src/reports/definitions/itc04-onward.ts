import type { ReportDefinition } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import { itemLabel } from './shared'
import { party, periodFilter, periodOf, uqcOf } from './itc04-shared'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * ITC-04, Table 5B: our own inputs sent on straight from one job worker to
 * another in the period (section 143(1)(a)).
 *
 * One row per onward challan line and the earlier challan it settles: the job
 * worker it left, the challan it first went out on, the onward challan it
 * went on, the work done, what went and to whom. A customer's material is
 * theirs to declare as principal.
 */
export const itc04Onward: ReportDefinition = {
  id: 'itc04-onward',
  module: 'inventory',
  title: 'ITC-04 Table 5B: Sent On to Another Job Worker',
  description:
    'For the GST return ITC-04: our own inputs sent on straight from one job worker to another in the period, against the challans they first went out on — in the form’s order, ready to check and copy into the GST offline tool.',
  filters: [periodFilter],
  columns: [
    { key: 'jwGstin', label: 'GSTIN of Job Worker', type: 'text', width: 18 },
    { key: 'jwState', label: 'State (if Unregistered)', type: 'text', width: 20 },
    { key: 'jwType', label: "Job Worker's Type", type: 'text', width: 13 },
    { key: 'jobWorker', label: 'Job Worker (sent from)', type: 'text', width: 24 },
    { key: 'originalChallan', label: 'Original Challan No.', type: 'text', width: 18 },
    { key: 'originalDate', label: 'Original Challan Date', type: 'date', width: 13 },
    { key: 'onwardChallan', label: 'Challan No. (sent on)', type: 'text', width: 18 },
    { key: 'onwardDate', label: 'Challan Date (sent on)', type: 'date', width: 13 },
    { key: 'nature', label: 'Nature of Job Work', type: 'text', width: 18 },
    { key: 'description', label: 'Description of Goods', type: 'text', width: 30 },
    { key: 'uqc', label: 'UQC', type: 'text', width: 7 },
    { key: 'qty', label: 'Quantity', type: 'qty', total: 'none' },
    { key: 'toGstin', label: 'GSTIN / State of Job Worker Sent To', type: 'text', width: 22 },
    { key: 'toJobWorker', label: 'Job Worker Sent To', type: 'text', width: 24 },
    { key: 'check', label: 'To Check', type: 'text', width: 30 },
  ],
  pivot: {
    rows: ['jobWorker', 'toJobWorker'],
    values: ['qty'],
    note: 'Open a job worker to see where its material went on to.',
  },

  async run({ tx, params, rowCap }) {
    const period = periodOf(params)
    const sources = await tx.jobWorkChallanSource.findMany({
      where: {
        line: {
          ownership: { not: 'CUSTOMER_OWNED' },
          challan: {
            status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] },
            challanDate: { gte: period.from, lte: period.to },
          },
        },
      },
      select: {
        qty: true,
        line: {
          select: {
            item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
            challan: {
              select: {
                challanNumber: true,
                challanDate: true,
                jobWorker: { select: { name: true, gstin: true, state: true, stateCode: true } },
                fromJobWorker: { select: { name: true, gstin: true, state: true, stateCode: true } },
              },
            },
          },
        },
        parentLine: { select: { challan: { select: { challanNumber: true, challanDate: true, process: true } } } },
      },
    })
    const theirs = await tx.jobWorkChallanSource.count({
      where: {
        line: {
          ownership: 'CUSTOMER_OWNED',
          challan: { status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] }, challanDate: { gte: period.from, lte: period.to } },
        },
      },
    })

    const all = sources
      .map((x) => {
        const c = x.line.challan
        const from = party(c.fromJobWorker ?? { name: '—', gstin: null, state: null, stateCode: null })
        const to = party(c.jobWorker)
        return {
          jwGstin: from.gstin ?? '',
          jwState: from.stateLabel,
          jwType: from.type,
          jobWorker: from.name,
          originalChallan: x.parentLine.challan.challanNumber,
          originalDate: x.parentLine.challan.challanDate,
          onwardChallan: c.challanNumber,
          onwardDate: c.challanDate,
          nature: x.parentLine.challan.process,
          description: itemLabel(x.line.item.name, x.line.item),
          uqc: uqcOf(x.line.item.uom?.symbol),
          qty: r3(Number(x.qty)),
          toGstin: to.gstin ?? to.stateLabel,
          toJobWorker: to.name,
          check: [!from.gstin && !from.stateLabel ? 'Job worker sent from has no GSTIN or state' : '', !to.gstin && !to.stateLabel ? 'Job worker sent to has no GSTIN or state' : '']
            .filter(Boolean)
            .join('; '),
        }
      })
      .sort((a, b) => a.onwardDate.getTime() - b.onwardDate.getTime())
    const rows = all.slice(0, rowCap)
    const toCheck = all.filter((r) => r.check)

    return {
      rows,
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length
          ? `${period.label}: ${all.length} ${all.length === 1 ? 'line' : 'lines'} for Table 5B${toCheck.length ? `; ${toCheck.length} to check` : ''}.`
          : `${period.label}: nothing of ours went on from one job worker to another — Table 5B is empty.`,
        kpis: [
          { label: 'Lines sent on', value: all.length || null, format: 'integer', basis: 'from one job worker to another' },
          { label: 'Original challans', value: all.length ? new Set(all.map((r) => r.originalChallan)).size : null, format: 'integer', basis: 'the goods first went out on' },
          { label: 'To check', value: all.length ? toCheck.length : null, format: 'integer', basis: 'before filing', tone: toCheck.length ? 'warn' : 'good' },
        ],
        exceptions: toCheck.length
          ? [{ label: 'Lines to check before filing', value: toCheck.length, format: 'integer', basis: 'missing GSTIN or state', tone: 'warn' }]
          : [],
        panels: [],
        insights: theirs
          ? [`${theirs} ${theirs === 1 ? 'line' : 'lines'} of customers' material also went on between job workers — theirs to declare as principal, so not here.`]
          : [],
        caveats: [
          `Period ${period.label}${period.chosen ? '' : ' — the half-year we are in, as no period was picked'}: onward challans dated in it, against original challans from any earlier period.`,
          "Only our own inputs; a customer's material is theirs to declare as principal.",
          'The challan it went on under is ours, issued as principal (circular 38/12/2018 allows either).',
          'This is the form’s content, not the GST offline tool’s file: copy it into ITC_04_Offline.xls and let the tool check it.',
        ],
      },
    }
  },
}
