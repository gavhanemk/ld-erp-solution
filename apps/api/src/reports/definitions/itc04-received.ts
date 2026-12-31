import type { ReportDefinition, ReportParams } from '../types'
import type { Prisma } from '@prisma/client'
import { ITEM_SHADE } from '../../lib/fabric'
import { itemLabel } from './shared'
import { itc04Period, party, periodFilter, uqcOf } from './itc04-shared'
import { hasMoAndStep } from '../../services/jobWork/floorOrders'
import { splitByWeight } from '../../services/jobWork/figures'

const r3 = (n: number) => Math.round(n * 1000) / 1000

type Tx = Prisma.TransactionClient

/**
 * ITC-04, Tables 5A and 5B: our own inputs received back from job workers in
 * the period, and the losses and wastes (D3, docs/15 §17).
 *
 *  - 5A: back from the job worker the goods were first sent to — a receipt on
 *    one of our own challans, and production's returns from outside units.
 *  - 5B: back from a job worker OTHER than the one first sent to — a receipt
 *    on an onward challan (sent on from one job worker to another). Its
 *    original challan is ours, to the first job worker, found by walking the
 *    onward chain back; a receipt spanning two original challans is split
 *    between them by what each sent on.
 *
 * One row per receipt line (and original challan), in the form's order. A
 * customer's material is theirs to declare. Losses and wastes: process loss,
 * damaged, and written off as lost (R50).
 */

const columns: ReportDefinition['columns'] = [
  { key: 'jwGstin', label: 'GSTIN of Job Worker', type: 'text', width: 18 },
  { key: 'jwState', label: 'State (if Unregistered)', type: 'text', width: 20 },
  { key: 'jwType', label: "Job Worker's Type", type: 'text', width: 13 },
  { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
  { key: 'originalChallan', label: 'Original Challan No.', type: 'text', width: 18 },
  { key: 'originalDate', label: 'Original Challan Date', type: 'date', width: 13 },
  { key: 'theirChallan', label: "Job Worker's Challan No.", type: 'text', width: 18 },
  { key: 'theirDate', label: "Job Worker's Challan Date", type: 'date', width: 13 },
  { key: 'nature', label: 'Nature of Job Work', type: 'text', width: 18 },
  { key: 'description', label: 'Description of Goods', type: 'text', width: 30 },
  { key: 'uqc', label: 'UQC', type: 'text', width: 7 },
  { key: 'qty', label: 'Quantity', type: 'qty', total: 'none' },
  { key: 'lossUqc', label: 'Losses & Wastes UQC', type: 'text', width: 9 },
  { key: 'lossQty', label: 'Losses & Wastes Qty', type: 'qty', total: 'none' },
  { key: 'ourReceipt', label: 'Our Receipt', type: 'text', width: 16 },
  { key: 'sentOnBy', label: 'Sent On By', type: 'text', width: 20 },
  { key: 'source', label: 'From', type: 'text', width: 12 },
  { key: 'check', label: 'To Check', type: 'text', width: 30 },
]

type Row = {
  jwGstin: string
  jwState: string
  jwType: string
  jobWorker: string
  originalChallan: string
  originalDate: Date | null
  theirChallan: string
  theirDate: Date
  nature: string
  description: string
  uqc: string
  qty: number
  lossUqc: string
  lossQty: number
  ourReceipt: string
  sentOnBy: string
  source: string
  check: string
}

type ParentLine = {
  challan: { challanNumber: string; challanDate: Date; fromJobWorkerId: string | null }
  sources?: Array<{ qty: Prisma.Decimal; parentLine: ParentLine }>
}

/** An onward line's sources, three job workers deep: enough for every chain met so far. */
const challanPick = { select: { challanNumber: true, challanDate: true, fromJobWorkerId: true } } as const
const sourcesPick = {
  select: {
    qty: true,
    parentLine: {
      select: {
        challan: challanPick,
        sources: { select: { qty: true, parentLine: { select: { challan: challanPick, sources: { select: { qty: true, parentLine: { select: { challan: challanPick } } } } } } } },
      },
    },
  },
} as const

/** The original challans (ours, to the first job worker) behind an onward line, each with its share. */
function roots(sources: Array<{ qty: Prisma.Decimal; parentLine: ParentLine }>, share = 1): Array<{ challanNumber: string; challanDate: Date; weight: number; deep: boolean }> {
  const total = sources.reduce((t, s) => t + Number(s.qty), 0) || 1
  return sources.flatMap((s) => {
    const w = (share * Number(s.qty)) / total
    const p = s.parentLine
    if (!p.challan.fromJobWorkerId) return [{ challanNumber: p.challan.challanNumber, challanDate: p.challan.challanDate, weight: w, deep: false }]
    if (p.sources?.length) return roots(p.sources, w)
    // Deeper than read: named by the deepest challan read, to be checked.
    return [{ challanNumber: p.challan.challanNumber, challanDate: p.challan.challanDate, weight: w, deep: true }]
  })
}

async function storeRows(tx: Tx, period: { from: Date; to: Date }, table: '5A' | '5B') {
  const lines = await tx.jobWorkReturnLine.findMany({
    where: {
      jobWorkReturn: { cancelledAt: null, returnDate: { gte: period.from, lte: period.to } },
      challanLine: { challan: { status: { not: 'CANCELLED' }, fromJobWorkerId: table === '5A' ? null : { not: null } } },
    },
    orderBy: [{ jobWorkReturn: { returnDate: 'asc' } }, { jobWorkReturn: { returnNumber: 'asc' } }],
    select: {
      itemId: true,
      receivedQty: true,
      rejectedQty: true,
      unworkedQty: true,
      wastedQty: true,
      excessLossQty: true,
      damagedQty: true,
      lostQty: true,
      item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      jobWorkReturn: { select: { returnNumber: true, returnDate: true, theirChallanNo: true, theirChallanDate: true } },
      challanLine: {
        select: {
          ownership: true,
          itemId: true,
          item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          sources: sourcesPick,
          challan: {
            select: {
              challanNumber: true,
              challanDate: true,
              process: true,
              fromJobWorker: { select: { name: true } },
              jobWorker: { select: { name: true, gstin: true, state: true, stateCode: true } },
            },
          },
        },
      },
    },
  })
  const theirs = lines.filter((l) => l.challanLine.ownership === 'CUSTOMER_OWNED').length
  const rows = lines
    .filter((l) => l.challanLine.ownership !== 'CUSTOMER_OWNED')
    .flatMap((l): Row[] => {
      const p = party(l.challanLine.challan.jobWorker)
      const theirNo = l.jobWorkReturn.theirChallanNo?.trim() || ''
      // Sent back unworked is received back too, so the return balances: with what came back when it is
      // the same item, else on a row of its own as the input it is.
      const unworked = Number(l.unworkedQty)
      const sameItem = l.itemId === l.challanLine.itemId
      const qty = r3(Number(l.receivedQty) + Number(l.rejectedQty) + (sameItem ? unworked : 0))
      // Every loss is a loss here: process loss (excess too), damaged, and lost (R50).
      const loss = r3(Number(l.wastedQty) + Number(l.damagedQty) + Number(l.lostQty))
      const base = {
        jwGstin: p.gstin ?? '',
        jwState: p.stateLabel,
        jwType: p.type,
        jobWorker: p.name,
        theirChallan: theirNo,
        // Their challan's own date when it was entered; the day it came in otherwise.
        theirDate: l.jobWorkReturn.theirChallanDate ?? l.jobWorkReturn.returnDate,
        nature: l.challanLine.challan.process,
        description: itemLabel(l.item.name, l.item),
        uqc: uqcOf(l.item.uom?.symbol),
        lossUqc: uqcOf(l.challanLine.item.uom?.symbol),
        ourReceipt: l.jobWorkReturn.returnNumber,
        sentOnBy: l.challanLine.challan.fromJobWorker?.name ?? '',
        source: 'Store challan',
      }
      const unworkedRow = !sameItem && unworked > 0.0005 ? { ...base, description: `${itemLabel(l.challanLine.item.name, l.challanLine.item)} (back unworked)`, uqc: uqcOf(l.challanLine.item.uom?.symbol), lossUqc: '' } : null
      const checks = (deep: boolean) =>
        [
          !p.gstin && !p.stateLabel ? 'Job worker has no GSTIN or state' : '',
          !theirNo ? "Their challan no. missing: ask the job worker" : '',
          Number(l.excessLossQty) > 0 ? `Of the losses, ${r3(Number(l.excessLossQty))} ${l.challanLine.item.uom?.symbol ?? ''} is excess loss, for the job worker's bill` : '',
          Number(l.lostQty) > 0 ? `${r3(Number(l.lostQty))} written off as lost` : '',
          deep ? 'Sent on through more than three job workers: check the original challan' : '',
        ]
          .filter(Boolean)
          .join('; ')
      if (table === '5A') {
        const at = { originalChallan: l.challanLine.challan.challanNumber, originalDate: l.challanLine.challan.challanDate }
        return [
          ...(qty > 0 || loss > 0 || !unworkedRow ? [{ ...base, ...at, qty, lossQty: loss, check: checks(false) }] : []),
          ...(unworkedRow ? [{ ...unworkedRow, ...at, qty: r3(unworked), lossQty: 0, check: checks(false) }] : []),
        ]
      }
      // 5B: the original challans behind the onward one, each with its share of what came back.
      const origin = roots(l.challanLine.sources as unknown as Array<{ qty: Prisma.Decimal; parentLine: ParentLine }>)
      if (!origin.length) {
        const none = [checks(false), 'No original challan found'].filter(Boolean).join('; ')
        return [
          { ...base, originalChallan: '', originalDate: null, qty, lossQty: loss, check: none },
          ...(unworkedRow ? [{ ...unworkedRow, originalChallan: '', originalDate: null, qty: r3(unworked), lossQty: 0, check: none }] : []),
        ]
      }
      const q = splitByWeight(qty, origin.map((o) => o.weight), false)
      const lq = splitByWeight(loss, origin.map((o) => o.weight), false)
      const uq = unworkedRow ? splitByWeight(unworked, origin.map((o) => o.weight), false) : []
      return origin.flatMap((o, k) => [
        { ...base, originalChallan: o.challanNumber, originalDate: o.challanDate, qty: q[k], lossQty: lq[k], check: checks(o.deep) },
        ...(unworkedRow && uq[k] > 0 ? [{ ...unworkedRow, originalChallan: o.challanNumber, originalDate: o.challanDate, qty: uq[k], lossQty: 0, check: checks(o.deep) }] : []),
      ])
    })
  return { rows, theirs }
}

/**
 * The trims a unit had with production's challans (24 Dec 2026), as they were settled in the period: returned unused,
 * and damaged or short as losses (5A). Trims used went back inside the pieces they were used on: no row of their own.
 */
async function floorTrimRows(tx: Tx, period: { from: Date; to: Date }): Promise<Row[]> {
  const settles = await tx.processTransferTrimSettle.findMany({
    where: { settledOn: { gte: period.from, lte: period.to }, trim: { transfer: { vendorId: { not: null }, cancelledAt: null, mo: { isJobWork: false } } } },
    orderBy: { settledOn: 'asc' },
    select: {
      returnedQty: true,
      damagedQty: true,
      shortQty: true,
      theirChallanNo: true,
      settledOn: true,
      trim: {
        select: {
          mrLine: { select: { ownership: true, item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } },
          transfer: { select: { transferNumber: true, dispatchDate: true, toStep: { select: { name: true } }, mo: { select: { moNumber: true } }, vendor: { select: { name: true, gstin: true, state: true, stateCode: true } } } },
        },
      },
    },
  })
  return settles
    .filter((s) => s.trim.mrLine.ownership !== 'CUSTOMER_OWNED' && s.trim.transfer.vendor && Number(s.returnedQty) + Number(s.damagedQty) + Number(s.shortQty) > 0)
    .map((s) => {
      const p = party(s.trim.transfer.vendor!)
      const item = s.trim.mrLine.item
      const theirNo = s.theirChallanNo?.trim() || ''
      const loss = r3(Number(s.damagedQty) + Number(s.shortQty))
      return {
        jwGstin: p.gstin ?? '',
        jwState: p.stateLabel,
        jwType: p.type,
        jobWorker: p.name,
        originalChallan: s.trim.transfer.transferNumber,
        originalDate: s.trim.transfer.dispatchDate,
        theirChallan: theirNo,
        theirDate: s.settledOn,
        nature: s.trim.transfer.toStep.name,
        description: `${itemLabel(item.name, item)} (trims, back unused) — ${s.trim.transfer.mo.moNumber}`,
        uqc: uqcOf(item.uom?.symbol),
        qty: r3(Number(s.returnedQty)),
        lossUqc: loss ? uqcOf(item.uom?.symbol) : '',
        lossQty: loss,
        ourReceipt: '',
        sentOnBy: '',
        source: 'Production',
        check: [!p.gstin && !p.stateLabel ? 'Job worker has no GSTIN or state' : '', !theirNo ? "Their challan no. missing: ask the job worker" : ''].filter(Boolean).join('; '),
      } satisfies Row
    })
}

/** Production's returns from outside units, own orders only: always back from the unit they went to (5A). */
async function floorRows(tx: Tx, period: { from: Date; to: Date }) {
  const touched = await tx.wipEvent.findMany({
    where: { type: 'VENDOR_RETURN', reversedAt: null, eventDate: { gte: period.from, lte: period.to }, jobWorkOrderId: { not: null } },
    select: { jobWorkOrderId: true },
    distinct: ['jobWorkOrderId'],
  })
  const orders = (
    touched.length
      ? await tx.jobWorkOrder.findMany({
          where: { id: { in: touched.map((t) => t.jobWorkOrderId!) } },
          select: {
            step: { select: { name: true } },
            vendor: { select: { name: true, gstin: true, state: true, stateCode: true } },
            mo: { select: { moNumber: true, isJobWork: true, lines: { select: { style: { select: { name: true } } } } } },
            transfers: {
              where: { cancelledAt: null },
              orderBy: { dispatchDate: 'asc' },
              select: { transferNumber: true, dispatchDate: true, lines: { select: { dispatchedQty: true } } },
            },
            wipEvents: {
              where: { type: 'VENDOR_RETURN', reversedAt: null },
              orderBy: { eventDate: 'asc' },
              select: { eventDate: true, theirChallanNo: true, entries: { select: { bucket: true, qty: true } } },
            },
          },
        })
      : []
  ).filter(hasMoAndStep)
  const theirOrders = orders.filter((o) => o.mo.isJobWork).length
  const rows = orders
    .filter((o) => !o.mo.isJobWork)
    .flatMap((o) => {
      const p = party(o.vendor)
      const styles = [...new Set(o.mo.lines.map((l) => l.style.name))].join(', ')
      const row = (t: (typeof o.transfers)[number] | null, e: (typeof o.wipEvents)[number], qty: number, loss: number): Row => {
        const theirNo = e.theirChallanNo?.trim() || ''
        return {
          jwGstin: p.gstin ?? '',
          jwState: p.stateLabel,
          jwType: p.type,
          jobWorker: p.name,
          originalChallan: t?.transferNumber ?? '',
          originalDate: t?.dispatchDate ?? null,
          theirChallan: theirNo,
          theirDate: e.eventDate,
          nature: o.step.name,
          description: `${styles || 'Garment'} pieces — ${o.mo.moNumber}`,
          uqc: 'PCS',
          qty,
          lossUqc: loss ? 'PCS' : '',
          lossQty: loss,
          ourReceipt: '',
          sentOnBy: '',
          source: 'Production',
          check: [!p.gstin && !p.stateLabel ? 'Job worker has no GSTIN or state' : '', !theirNo ? "Their challan no. missing: ask the job worker" : '', !t ? 'More came back than went out on challans' : '']
            .filter(Boolean)
            .join('; '),
        }
      }
      // What each challan still has out, oldest first: returns settle against them in turn.
      const pool = o.transfers.map((t) => ({ t, left: t.lines.reduce((s, l) => s + l.dispatchedQty, 0) }))
      const out: Row[] = []
      for (const e of o.wipEvents) {
        const sum = (b: string) => e.entries.filter((x) => x.bucket === b && x.qty > 0).reduce((s, x) => s + x.qty, 0)
        // Accepted: done at the outside stage, or (job work Part 6) straight into the next stage of ours (in hand).
        let back = sum('DONE') + sum('WIP') + sum('REJECTED')
        let lost = sum('DAMAGED')
        const inPeriod = e.eventDate >= period.from && e.eventDate <= period.to
        for (const slot of pool) {
          if (back + lost <= 0) break
          if (slot.left <= 0) continue
          const take = Math.min(slot.left, back + lost)
          slot.left -= take
          const q = Math.min(take, back)
          back -= q
          const l = take - q
          lost -= l
          if (inPeriod) out.push(row(slot.t, e, q, l))
        }
        // More back than went out on challans: still shown, against no challan, to be looked at.
        if (back + lost > 0 && inPeriod) out.push(row(null, e, back, lost))
      }
      return out
    })
  return { rows, theirOrders }
}

function receivedTable(table: '5A' | '5B'): ReportDefinition {
  const a = table === '5A'
  return {
    id: a ? 'itc04-received' : 'itc04-received-other',
    module: 'inventory',
    title: a ? 'ITC-04 Table 5A: Received Back from Job Workers' : 'ITC-04 Table 5B: Received Back from Another Job Worker',
    description: a
      ? 'For the GST return ITC-04: our own inputs received back in the period from the job worker they were first sent to, against the challans they went out on, with losses and wastes — in the form’s order.'
      : 'For the GST return ITC-04: our own inputs received back in the period from a job worker other than the one they were first sent to — sent on between job workers — against our original challan, with losses and wastes.',
    filters: [periodFilter],
    columns,
    summary: {
      title: a ? 'Largest losses at job workers' : 'Largest losses on goods sent on',
      columns: ['originalChallan', 'jobWorker', 'description', 'lossQty', 'lossUqc'],
      by: 'lossQty',
      limit: 12,
    },
    pivot: {
      rows: ['jobWorker', 'originalChallan'],
      values: ['qty', 'lossQty'],
      slicers: ['source'],
      note: 'Open a job worker to see each original challan.',
    },

    async run({ tx, params, rowCap }: { tx: Tx; params: ReportParams; rowCap: number }) {
      const period = await itc04Period(params)
      const store = await storeRows(tx, period, table)
      const floor = a ? await floorRows(tx, period) : { rows: [] as Row[], theirOrders: 0 }
      // Trims settled with outside units (24 Dec 2026): returned unused, or lost.
      const trimRows = a ? await floorTrimRows(tx, period) : []
      const all = [...store.rows, ...floor.rows, ...trimRows].sort((x, y) => x.theirDate.getTime() - y.theirDate.getTime())
      const rows = all.slice(0, rowCap)
      const toCheck = all.filter((r) => r.check)
      const withLoss = all.filter((r) => r.lossQty > 0)

      const insights: string[] = []
      insights.push(period.kind === 'FY' ? `The yearly return for ${period.label} is due by ${period.due}.` : `The half-yearly return for ${period.label} is due by ${period.due}.`)
      if (withLoss.length) insights.push(`${withLoss.length} ${withLoss.length === 1 ? 'line has' : 'lines have'} losses or wastes — process loss, damaged, or written off as lost.`)
      if (toCheck.length) insights.push(`${toCheck.length} ${toCheck.length === 1 ? 'line needs' : 'lines need'} a look before filing — see To Check.`)
      if (store.theirs || floor.theirOrders)
        insights.push(
          `Left out as the customers' to declare: ${[store.theirs ? `${store.theirs} store receipt ${store.theirs === 1 ? 'line' : 'lines'}` : '', floor.theirOrders ? `returns on ${floor.theirOrders} production job-work ${floor.theirOrders === 1 ? 'order' : 'orders'}` : ''].filter(Boolean).join(' and ')} of customers' material.`,
        )

      return {
        rows,
        totalRows: all.length > rowCap ? all.length : undefined,
        analysis: {
          headline: all.length
            ? `${period.label}: ${all.length} ${all.length === 1 ? 'line' : 'lines'} for Table ${table}${withLoss.length ? `, ${withLoss.length} with losses` : ''}${toCheck.length ? `; ${toCheck.length} to check` : ''}.`
            : a
              ? `${period.label}: nothing of ours came back from the job workers it was sent to — Table 5A is empty.`
              : `${period.label}: nothing of ours came back from a job worker it was sent on to — Table 5B is empty.`,
          kpis: [
            { label: 'Lines received back', value: all.length || null, format: 'integer', basis: a ? `${store.rows.length} store, ${floor.rows.length} production` : 'on onward challans' },
            { label: 'Original challans', value: all.length ? new Set(all.map((r) => r.originalChallan).filter(Boolean)).size : null, format: 'integer', basis: 'goods came back against' },
            { label: 'Lines with losses', value: all.length ? withLoss.length : null, format: 'integer', basis: 'process loss, damaged or lost' },
            { label: 'To check', value: all.length ? toCheck.length : null, format: 'integer', basis: 'before filing', tone: toCheck.length ? 'warn' : 'good' },
          ],
          exceptions: toCheck.length
            ? [{ label: 'Lines to check before filing', value: toCheck.length, format: 'integer', basis: "missing GSTIN or state, or the job worker's challan no.", tone: 'warn' }]
            : [],
          panels: [],
          insights,
          caveats: [
            `Period ${period.label}${period.chosen ? '' : ' — the period we are in, as none was picked'}: receipts dated in it, against challans from any earlier period.`,
            a
              ? 'Table 5A: back from the job worker the goods were first sent to. Goods sent on to another job worker and back from that one are in Table 5B.'
              : 'Table 5B: back from a job worker other than the one first sent to. The original challan is ours to the first job worker, found by walking the onward challans back; a receipt from two original challans is split between them by what each sent on. The CA confirms this mapping before the first filing (docs/15 §8, Q9).',
            "Only our own inputs; a customer's material is theirs to declare as principal.",
            ...(a ? ["Trims sent with production's challans: those returned unused, and those damaged or short, are listed on the day they were settled; those used came back inside the pieces they were used on, so they have no row of their own."] : []),
            "The job worker's challan date is their challan's own date when it was entered on our receipt; the day we received the goods otherwise.",
            'Losses & wastes are the process loss (above the allowance too), what was damaged at the unit, and what was written off as lost — in the unit the goods went out in.',
            'Material sent back unworked is received back too: in the quantity when the same item came back, else on a row of its own as the item that went out.',
            ...(a ? ["Production's returns are matched to the challans their pieces went out on, oldest first."] : []),
            'This is the form’s content, not the GST offline tool’s file: copy it into ITC_04_Offline.xls and let the tool check it.',
          ],
        },
      }
    },
  }
}

export const itc04Received = receivedTable('5A')
export const itc04ReceivedOther = receivedTable('5B')
