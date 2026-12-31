import type { Prisma } from '@prisma/client'
import type { ReportDefinition } from '../types'
import { dateRangeFilters, istDayEnd, istDayStart, periodLabel, round2 } from './shared'
import { rupees } from './inventory-shared'
import { challanLineFigures, floorOrderFigures, orderLineFigures } from '../../services/jobWork/lineFigures.service'
import { lossAgainstNorm } from '../../services/jobWork/figures'
import { jobWorkThresholds } from '../../services/jobWork/thresholds'

/**
 * Job Work Out's reports (docs/15 §17; spec §9). Every quantity here is
 * counted by R17's figures (services/jobWork/figures.ts, lineFigures) — the
 * same function the screens use — so the reports agree with each other and
 * with the order screen.
 */

type Tx = Prisma.TransactionClient

const r3 = (n: number) => Math.round(n * 1000) / 1000
const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const daysFrom = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / 86_400_000)
const LIVE = ['RELEASED', 'IN_PROGRESS', 'OPEN', 'COMPLETED'] as const

const workerFilter = { key: 'jobWorkerId', label: 'Job worker', type: 'select' as const, optionsFrom: 'suppliers' as const }

// ─── 2. Pending and overdue orders ───────────────────────────

export const jobWorkOrdersDue: ReportDefinition = {
  id: 'job-work-orders-due',
  module: 'inventory',
  title: 'Job Work Orders: Pending and Overdue',
  description: 'Every job work order still out — store and Production Floor — line by line: sent, back, still with the job worker, due back, and how late.',
  filters: [workerFilter, { key: 'overdueOnly', label: 'Overdue only', type: 'boolean' }],
  columns: [
    { key: 'status', label: 'Status', type: 'badge', width: 12, badges: { OVERDUE: 'Overdue', DUE: 'Due soon', OUT: 'Out' }, badgeTones: { OVERDUE: 'bad', DUE: 'warn', OUT: 'normal' } },
    { key: 'orderNumber', label: 'Order', type: 'text', width: 18 },
    { key: 'source', label: 'From', type: 'text', width: 10 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'process', label: 'Process', type: 'text', width: 16 },
    { key: 'forWhat', label: 'For', type: 'text', width: 16 },
    { key: 'item', label: 'Goes Out', type: 'text', width: 26 },
    { key: 'uom', label: 'Unit', type: 'text', width: 7 },
    { key: 'sent', label: 'Sent', type: 'qty', total: 'none' },
    { key: 'settled', label: 'Accounted For', type: 'qty', total: 'none' },
    { key: 'pending', label: 'Still With Them', type: 'qty', total: 'none' },
    { key: 'received', label: 'Received', type: 'qty', total: 'none' },
    { key: 'expectedBy', label: 'Due Back', type: 'date', width: 13 },
    { key: 'daysLate', label: 'Days Late', type: 'integer', total: 'none' },
    { key: 'daysOut', label: 'Days Out', type: 'integer', total: 'none' },
  ],
  summary: { title: 'Longest overdue', columns: ['orderNumber', 'jobWorker', 'item', 'pending', 'daysLate'], by: 'daysLate', limit: 12 },

  async run({ tx, params, rowCap }) {
    const now = new Date()
    const orders = await tx.jobWorkOrder.findMany({
      where: { status: { in: [...LIVE] }, ...(params.jobWorkerId ? { vendorId: params.jobWorkerId } : {}) },
      select: {
        id: true,
        orderNumber: true,
        source: true,
        expectedBy: true,
        vendor: { select: { name: true } },
        operation: { select: { name: true } },
        step: { select: { name: true } },
        mo: { select: { moNumber: true } },
        so: { select: { soNumber: true } },
        lines: { select: { id: true, inputItem: { select: { name: true, uom: { select: { symbol: true } } } } } },
      },
    })
    const store = await orderLineFigures(tx, orders.filter((o) => o.source === 'STORE').map((o) => o.id), now)
    const floor = await floorOrderFigures(tx, { id: { in: orders.filter((o) => o.source === 'FLOOR').map((o) => o.id) } }, now)
    const statusOf = (pending: number, due: Date | null) => (!(pending > 0.0005) ? null : due && day(due) < day(now) ? 'OVERDUE' : due && daysFrom(now, due) <= 1 ? 'DUE' : 'OUT')
    const all = orders.flatMap((o) => {
      const base = {
        orderNumber: o.orderNumber,
        source: o.source === 'FLOOR' ? 'Floor' : 'Store',
        jobWorker: o.vendor.name,
        process: o.operation?.name ?? o.step?.name ?? '',
        forWhat: o.mo?.moNumber ?? o.so?.soNumber ?? 'Stock',
        expectedBy: o.expectedBy,
        daysLate: o.expectedBy && day(o.expectedBy) < day(now) ? daysFrom(o.expectedBy, now) : null,
      }
      if (o.source === 'FLOOR') {
        const f = floor.get(o.id)
        const status = f ? statusOf(f.pending, o.expectedBy) : null
        return f && status ? [{ status, ...base, item: `Bundles for ${o.step?.name ?? 'the step'}`, uom: 'pcs', sent: f.sent, settled: f.settled, pending: f.pending, received: f.received, daysOut: f.daysOut }] : []
      }
      return o.lines.flatMap((l) => {
        const f = store.get(l.id)
        const status = f ? statusOf(f.pending, o.expectedBy) : null
        return f && status ? [{ status, ...base, item: l.inputItem.name, uom: l.inputItem.uom?.symbol ?? '', sent: f.sent, settled: f.settled, pending: f.pending, received: f.received, daysOut: f.daysOut }] : []
      })
    })
    const shown = all.filter((r) => !params.overdueOnly || r.status === 'OVERDUE').sort((a, b) => (b.daysLate ?? -1) - (a.daysLate ?? -1) || (b.daysOut ?? 0) - (a.daysOut ?? 0))
    const overdue = all.filter((r) => r.status === 'OVERDUE')
    const ordersOut = new Set(all.map((r) => r.orderNumber)).size
    return {
      rows: shown.slice(0, rowCap),
      totalRows: shown.length > rowCap ? shown.length : undefined,
      analysis: {
        headline: all.length ? `${ordersOut} ${ordersOut === 1 ? 'order has' : 'orders have'} goods out; ${new Set(overdue.map((r) => r.orderNumber)).size} overdue.` : 'No job work order has anything out.',
        kpis: [
          { label: 'Orders with goods out', value: all.length ? ordersOut : null, format: 'integer', basis: `${all.length} lines` },
          { label: 'Overdue', value: all.length ? new Set(overdue.map((r) => r.orderNumber)).size : null, format: 'integer', basis: 'past their due back date', tone: overdue.length ? 'bad' : 'good' },
          { label: 'Due today or tomorrow', value: all.length ? all.filter((r) => r.status === 'DUE').length : null, format: 'integer', basis: 'lines' },
        ],
        exceptions: overdue.length ? [{ label: 'Overdue lines', value: overdue.length, format: 'integer', basis: 'chase the job worker', tone: 'bad' }] : [],
        panels: [],
        insights: overdue.length ? [`The longest overdue: ${overdue.sort((a, b) => (b.daysLate ?? 0) - (a.daysLate ?? 0))[0].orderNumber}, ${overdue[0].daysLate} days late.`] : [],
        caveats: [
          'Each store order line is its own row, in its own unit; a Production Floor order is one row, in pieces.',
          'Still with them = sent (fresh and rework) − accounted for (used, back unworked, process loss, damaged, lost, sent on) — the same figures as the order screen.',
          'Due soon: due back today or tomorrow.',
        ],
      },
    }
  },
}

// ─── 3. GST return-by register, and the deemed-supply list (R52) ───

function gstRegister(deemedOnly: boolean): ReportDefinition {
  return {
    id: deemedOnly ? 'job-work-deemed-supply' : 'job-work-gst-register',
    module: 'inventory',
    title: deemedOnly ? 'Job Work: Deemed Supply (past the GST date)' : 'Job Work: GST Return-by Register',
    description: deemedOnly
      ? 'Our goods still with job workers past their GST return-by date (section 143): treated as supplied on the day they first left. For the accountant — the ERP raises no tax by itself.'
      : 'Every challan line still out, with its GST return-by date (a year for inputs, three for capital goods, from when we first sent it) and the days left.',
    filters: [workerFilter],
    columns: [
      ...(deemedOnly
        ? []
        : [{ key: 'gst', label: 'GST', type: 'badge' as const, width: 14, badges: { PAST: 'Past the date', NEAR: 'Near the date', OK: 'In time' }, badgeTones: { PAST: 'bad' as const, NEAR: 'warn' as const, OK: 'good' as const } }]),
      { key: 'challanNumber', label: 'Challan', type: 'text', width: 18 },
      { key: 'challanDate', label: deemedOnly ? 'Original Challan Date' : 'Sent On', type: 'date', width: 13 },
      { key: 'source', label: 'From', type: 'text', width: 10 },
      { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
      { key: 'item', label: 'Item', type: 'text', width: 28 },
      { key: 'owner', label: 'Whose', type: 'text', width: 16 },
      { key: 'uom', label: 'Unit', type: 'text', width: 7 },
      { key: 'pending', label: 'Still Out', type: 'qty', total: 'none' },
      { key: 'value', label: 'Value', type: 'money', total: 'sum' },
      { key: 'returnBy', label: 'Return By', type: 'date', width: 13 },
      { key: 'daysLeft', label: deemedOnly ? 'Days Past' : 'Days Left', type: 'integer', total: 'none' },
    ],
    summary: { title: deemedOnly ? 'Largest values past the date' : 'Closest to the date', columns: ['challanNumber', 'jobWorker', 'item', 'pending', 'value', 'returnBy'], by: 'value', limit: 12 },

    async run({ tx, params, rowCap }) {
      const now = new Date()
      const t = await jobWorkThresholds()
      const lines = await challanLineFigures(tx, params.jobWorkerId ? { challan: { jobWorkerId: params.jobWorkerId } } : {}, now)
      const facts = await tx.jobWorkChallanLine.findMany({
        where: { id: { in: lines.filter((l) => l.figures.pending > 0.0005).map((l) => l.id) } },
        select: {
          id: true,
          unitRate: true,
          ownership: true,
          ownerCustomer: { select: { name: true } },
          item: { select: { name: true, uom: { select: { symbol: true } } } },
          challan: { select: { challanNumber: true, challanDate: true, jobWorker: { select: { name: true } } } },
        },
      })
      const fromStore = facts.map((f) => {
        const fig = lines.find((l) => l.id === f.id)!.figures
        const left = fig.returnBy ? daysFrom(now, fig.returnBy) : null
        return {
          gst: left == null ? 'OK' : left < 0 ? 'PAST' : left <= t.gstWarnDays ? 'NEAR' : 'OK',
          challanNumber: f.challan.challanNumber,
          challanDate: f.challan.challanDate,
          source: 'Store',
          jobWorker: f.challan.jobWorker.name,
          item: f.item.name,
          owner: f.ownership === 'CUSTOMER_OWNED' ? (f.ownerCustomer?.name ?? 'A customer') : 'Ours',
          uom: f.item.uom?.symbol ?? '',
          pending: fig.pending,
          value: f.unitRate == null ? null : round2(fig.pending * Number(f.unitRate)),
          returnBy: fig.returnBy,
          daysLeft: left,
        }
      })
      // The floor's pieces at units: one row per order still holding some, from its first challan.
      const floorOrders = await tx.jobWorkOrder.findMany({
        where: { source: 'FLOOR', status: { in: [...LIVE] }, ...(params.jobWorkerId ? { vendorId: params.jobWorkerId } : {}) },
        select: {
          id: true,
          orderNumber: true,
          vendor: { select: { name: true } },
          step: { select: { name: true } },
          mo: { select: { moNumber: true, isJobWork: true } },
          transfers: { where: { cancelledAt: null }, orderBy: { dispatchDate: 'asc' }, select: { transferNumber: true, dispatchDate: true, valuePerPiece: true } },
        },
      })
      const floorFig = await floorOrderFigures(tx, { id: { in: floorOrders.map((o) => o.id) } }, now)
      const fromFloor = floorOrders.flatMap((o) => {
        const fig = floorFig.get(o.id)
        if (!fig || !(fig.pending > 0) || !o.transfers[0]) return []
        const left = fig.returnBy ? daysFrom(now, fig.returnBy) : null
        const valued = [...o.transfers].reverse().find((x) => x.valuePerPiece != null)
        return [
          {
            gst: left == null ? 'OK' : left < 0 ? 'PAST' : left <= t.gstWarnDays ? 'NEAR' : 'OK',
            challanNumber: o.transfers[0].transferNumber,
            challanDate: o.transfers[0].dispatchDate,
            source: 'Floor',
            jobWorker: o.vendor.name,
            item: `Pieces of ${o.mo?.moNumber ?? o.orderNumber} for ${o.step?.name ?? 'the step'}`,
            owner: o.mo?.isJobWork ? 'A customer' : 'Ours',
            uom: 'pcs',
            pending: fig.pending,
            value: valued ? round2(fig.pending * Number(valued.valuePerPiece)) : null,
            returnBy: fig.returnBy,
            daysLeft: left,
          },
        ]
      })
      const all = [...fromStore, ...fromFloor]
        .filter((r) => !deemedOnly || r.gst === 'PAST')
        .map((r) => (deemedOnly ? { ...r, daysLeft: r.daysLeft == null ? null : -r.daysLeft } : r))
        .sort((a, b) => (a.returnBy?.getTime() ?? 0) - (b.returnBy?.getTime() ?? 0))
      const past = all.filter((r) => r.gst === 'PAST')
      const near = all.filter((r) => r.gst === 'NEAR')
      const value = round2(all.reduce((s, r) => s + (r.value ?? 0), 0))
      return {
        rows: all.slice(0, rowCap),
        totalRows: all.length > rowCap ? all.length : undefined,
        analysis: {
          headline: deemedOnly
            ? past.length
              ? `${past.length} ${past.length === 1 ? 'line is' : 'lines are'} past the GST date, ${rupees(value)} of goods: for the accountant.`
              : 'Nothing is past its GST return-by date.'
            : all.length
              ? `${all.length} ${all.length === 1 ? 'line is' : 'lines are'} out: ${past.length} past the GST date, ${near.length} within ${t.gstWarnDays} days of it.`
              : 'Nothing is out at job workers.',
          kpis: [
            { label: deemedOnly ? 'Lines past the date' : 'Lines out', value: all.length || null, format: 'integer', basis: deemedOnly ? 'deemed supplied' : 'with a GST date' },
            { label: 'Value', value: all.length ? value : null, format: 'money', basis: 'at the rate they left at' },
            ...(deemedOnly ? [] : [{ label: `Within ${t.gstWarnDays} days`, value: all.length ? near.length : null, format: 'integer' as const, basis: 'bring them back', tone: near.length ? ('warn' as const) : ('good' as const) }]),
          ],
          exceptions: past.length ? [{ label: 'Past the GST date', value: past.length, format: 'integer', basis: 'deemed supplied the day they first left (R52)', tone: 'bad' }] : [],
          panels: [],
          insights: [],
          caveats: [
            'The return-by date is a year after we first sent the goods (inputs; three years for capital goods), kept through every onward challan; a customer’s goods count from their own challan.',
            "Past it, the goods are treated as supplied on the day they first left (section 143): the accountant decides what to pay; the ERP raises no tax by itself (R52).",
            `Near the date: within ${t.gstWarnDays} days (Settings → Preferences → Job work).`,
            "Production's pieces count from their first challan to the unit, at the value per piece on their latest challan.",
          ],
        },
      }
    },
  }
}
export const jobWorkGstRegister = gstRegister(false)
export const jobWorkDeemedSupply = gstRegister(true)

// ─── 4. Process loss against the norm ────────────────────────

export const jobWorkProcessLoss: ReportDefinition = {
  id: 'job-work-process-loss',
  module: 'inventory',
  title: 'Job Work: Process Loss against the Norm',
  description: 'By job worker, process and month: what was worked on, the process loss, what the order allowed, and the excess the job worker pays for.',
  filters: [...dateRangeFilters, workerFilter],
  columns: [
    { key: 'month', label: 'Month', type: 'text', width: 10 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'process', label: 'Process', type: 'text', width: 16 },
    { key: 'uom', label: 'Unit', type: 'text', width: 7 },
    { key: 'processed', label: 'Worked On', type: 'qty', total: 'none' },
    { key: 'processLoss', label: 'Process Loss', type: 'qty', total: 'none' },
    { key: 'lossPct', label: 'Loss %', type: 'percent', total: 'none' },
    { key: 'allowed', label: 'Allowed', type: 'qty', total: 'none' },
    { key: 'normPct', label: 'Norm %', type: 'percent', total: 'none' },
    { key: 'excess', label: 'Excess (theirs)', type: 'qty', total: 'none' },
    { key: 'excessValue', label: 'Excess Value', type: 'money', total: 'sum' },
  ],
  pivot: { rows: ['jobWorker', 'process'], values: ['processLoss', 'excess', 'excessValue'], note: 'Open a job worker to see each process.' },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : undefined
    const to = params.to ? istDayEnd(params.to) : undefined
    const lines = await tx.jobWorkReturnLine.findMany({
      where: {
        jobWorkReturn: { cancelledAt: null, ...(from || to ? { returnDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) },
        challanLine: { challan: { status: { not: 'CANCELLED' }, ...(params.jobWorkerId ? { jobWorkerId: params.jobWorkerId } : {}) } },
      },
      select: {
        consumedQty: true,
        unworkedQty: true,
        wastedQty: true,
        excessLossQty: true,
        excessLossValue: true,
        jobWorkReturn: { select: { returnDate: true } },
        orderLine: { select: { order: { select: { lossNormPct: true, operation: { select: { name: true } } } } } },
        challanLine: { select: { item: { select: { uom: { select: { symbol: true, decimalPlaces: true } } } }, challan: { select: { process: true, jobWorker: { select: { name: true } } } } } },
      },
    })
    const groups = new Map<string, { month: string; jobWorker: string; process: string; uom: string; processed: number; processLoss: number; allowed: number; excess: number; excessValue: number; norms: Set<number> }>()
    for (const l of lines) {
      const month = day(l.jobWorkReturn.returnDate).slice(0, 7)
      const process = l.orderLine?.order.operation?.name ?? l.challanLine.challan.process
      const uom = l.challanLine.item.uom?.symbol ?? ''
      const key = [month, l.challanLine.challan.jobWorker.name, process, uom].join('|')
      const g = groups.get(key) ?? { month, jobWorker: l.challanLine.challan.jobWorker.name, process, uom, processed: 0, processLoss: 0, allowed: 0, excess: 0, excessValue: 0, norms: new Set<number>() }
      // Worked on: what the line settled, less what came back unworked (no work was done to it).
      const processed = Number(l.consumedQty) - Number(l.unworkedQty)
      const norm = Number(l.orderLine?.order.lossNormPct ?? 0)
      const n = lossAgainstNorm({ processLoss: Number(l.wastedQty), processed, normPct: norm, places: l.challanLine.item.uom?.decimalPlaces ?? 3 })
      g.processed += processed
      g.processLoss += Number(l.wastedQty)
      g.allowed += n.allowed
      g.excess += Number(l.excessLossQty)
      g.excessValue += Number(l.excessLossValue)
      g.norms.add(norm)
      groups.set(key, g)
    }
    const all = [...groups.values()]
      .map((g) => ({
        month: g.month,
        jobWorker: g.jobWorker,
        process: g.process,
        uom: g.uom,
        processed: r3(g.processed),
        processLoss: r3(g.processLoss),
        lossPct: g.processed > 0 ? g.processLoss / g.processed : null,
        allowed: r3(g.allowed),
        normPct: g.norms.size === 1 ? [...g.norms][0] / 100 : null,
        excess: r3(g.excess),
        excessValue: round2(g.excessValue),
      }))
      .sort((a, b) => b.month.localeCompare(a.month) || a.jobWorker.localeCompare(b.jobWorker))
    const over = all.filter((r) => r.excess > 0)
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${over.length} of ${all.length} job worker-process-months lost more than the norm, ${rupees(round2(over.reduce((s, r) => s + r.excessValue, 0)))} for the job workers to pay.` : `No receipts, ${periodLabel(params).toLowerCase()}.`,
        kpis: [{ label: 'Above the norm', value: all.length ? over.length : null, format: 'integer', basis: `of ${all.length} rows`, tone: over.length ? 'warn' : 'good' }],
        exceptions: [],
        panels: [],
        insights: [],
        caveats: [
          'Worked on = what each receipt settled, less what came back unworked; the process loss and the excess as entered on the receipt; allowed = the order’s loss norm % of what was worked on.',
          'Store job work only: the Production Floor counts pieces passed, failed and damaged, with no process loss.',
          'A month is the month of the receipt.',
        ],
      },
    }
  },
}

// ─── 5. Job worker performance ───────────────────────────────

/**
 * How much comes back by count rather than on its own sticker (docs/15 §24 B11-7):
 * per job worker, process and unit, of what came back on lines sent on stickers.
 * A torn sticker picked from the list and reprinted is not by count (B12-3).
 */
export const jobWorkByCount: ReportDefinition = {
  id: 'job-work-by-count',
  module: 'inventory',
  title: 'Received by Count',
  description:
    'Of what came back on lines sent on stickers, how much was counted in without its own sticker — per job worker and process, with why: torn or missing, re-rolled or joined, or could not tell which roll.',
  filters: [...dateRangeFilters, workerFilter],
  columns: [
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 26 },
    { key: 'process', label: 'Process', type: 'text', width: 18 },
    { key: 'receipts', label: 'Receipts', type: 'integer', total: 'sum' },
    { key: 'unit', label: 'Unit', type: 'text', width: 8 },
    { key: 'back', label: 'Came Back on Stickered Lines', type: 'qty', total: 'none' },
    { key: 'byCount', label: 'By Count', type: 'qty', total: 'none' },
    { key: 'pct', label: 'By Count %', type: 'percent', total: 'none' },
    { key: 'torn', label: 'Torn or Missing', type: 'qty', total: 'none' },
    { key: 'rerolled', label: 'Re-rolled or Joined', type: 'qty', total: 'none' },
    { key: 'cantTell', label: "Can't Tell Which", type: 'qty', total: 'none' },
  ],
  summary: { title: 'Most received by count', columns: ['jobWorker', 'process', 'pct', 'byCount', 'unit'], by: 'pct', limit: 12 },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : undefined
    const to = params.to ? istDayEnd(params.to) : undefined
    const inPeriod = from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined
    const lines = await tx.jobWorkReturnLine.findMany({
      where: {
        jobWorkReturn: { cancelledAt: null, ...(inPeriod ? { returnDate: inPeriod } : {}) },
        challanLine: { rolls: { some: {} }, challan: { status: { not: 'CANCELLED' }, ...(params.jobWorkerId ? { jobWorkerId: params.jobWorkerId } : {}) } },
      },
      select: {
        returnId: true,
        receivedQty: true,
        unworkedQty: true,
        byCountQty: true,
        byCountReason: true,
        challanLine: { select: { item: { select: { uom: { select: { symbol: true } } } }, challan: { select: { process: true, jobWorker: { select: { name: true } } } } } },
      },
    })
    type Acc = { jobWorker: string; process: string; unit: string; receipts: Set<string>; back: number; byCount: number; torn: number; rerolled: number; cantTell: number }
    const acc = new Map<string, Acc>()
    for (const l of lines) {
      const c = l.challanLine.challan
      const unit = l.challanLine.item.uom?.symbol ?? ''
      const k = `${c.jobWorker.name}|${c.process}|${unit}`
      const a = acc.get(k) ?? (acc.set(k, { jobWorker: c.jobWorker.name, process: c.process, unit, receipts: new Set(), back: 0, byCount: 0, torn: 0, rerolled: 0, cantTell: 0 }), acc.get(k)!)
      const q = Number(l.byCountQty)
      a.receipts.add(l.returnId)
      a.back += Number(l.receivedQty) + Number(l.unworkedQty)
      a.byCount += q
      if (q > 0 && l.byCountReason === 'TORN_OR_MISSING') a.torn += q
      if (q > 0 && l.byCountReason === 'REROLLED_OR_JOINED') a.rerolled += q
      if (q > 0 && l.byCountReason === 'CANT_TELL') a.cantTell += q
    }
    const r3 = (n: number) => Math.round(n * 1000) / 1000
    const all = [...acc.values()]
      .map((a) => ({
        jobWorker: a.jobWorker,
        process: a.process,
        receipts: a.receipts.size,
        unit: a.unit,
        back: r3(a.back),
        byCount: r3(a.byCount),
        pct: a.back > 0 ? a.byCount / a.back : null,
        torn: r3(a.torn),
        rerolled: r3(a.rerolled),
        cantTell: r3(a.cantTell),
      }))
      .sort((a, b) => a.jobWorker.localeCompare(b.jobWorker) || a.process.localeCompare(b.process))
    const worst = [...all].filter((r) => r.byCount > 0).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))[0]
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: !all.length
          ? `Nothing came back on stickers, ${periodLabel(params).toLowerCase()}.`
          : worst
            ? `Most by count: ${worst.jobWorker} (${worst.process}), ${Math.round((worst.pct ?? 0) * 1000) / 10}% of what came back, ${periodLabel(params).toLowerCase()}.`
            : `Everything that came back on stickers came back on its own sticker, ${periodLabel(params).toLowerCase()}.`,
        kpis: [],
        exceptions: [],
        panels: [],
        insights: [],
        caveats: ['A torn sticker picked from the list and reprinted is not counted here: the roll was known.'],
      },
    }
  },
}

export const jobWorkPerformance: ReportDefinition = {
  id: 'job-work-performance',
  module: 'inventory',
  title: 'Job Worker Performance',
  description: 'Each job worker over the period: turnaround days, first-pass yield, rejection, damage and loss %, and how much came back on time.',
  filters: [...dateRangeFilters, workerFilter],
  columns: [
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 26 },
    { key: 'receipts', label: 'Receipts', type: 'integer', total: 'sum' },
    { key: 'turnaround', label: 'Turnaround Days', type: 'qty', total: 'none' },
    { key: 'firstPass', label: 'First-pass Yield', type: 'percent', total: 'none' },
    { key: 'rejection', label: 'Rejection %', type: 'percent', total: 'none' },
    { key: 'damage', label: 'Damage %', type: 'percent', total: 'none' },
    { key: 'loss', label: 'Loss %', type: 'percent', total: 'none' },
    { key: 'onTime', label: 'On Time %', type: 'percent', total: 'none' },
  ],
  summary: { title: 'Lowest first-pass yield', columns: ['jobWorker', 'firstPass', 'rejection', 'onTime'], by: 'rejection', limit: 12 },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : undefined
    const to = params.to ? istDayEnd(params.to) : undefined
    const inPeriod = from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined
    const lines = await tx.jobWorkReturnLine.findMany({
      where: {
        jobWorkReturn: { cancelledAt: null, ...(inPeriod ? { returnDate: inPeriod } : {}) },
        challanLine: { challan: { status: { not: 'CANCELLED' }, ...(params.jobWorkerId ? { jobWorkerId: params.jobWorkerId } : {}) } },
      },
      select: {
        returnId: true,
        consumedQty: true,
        unworkedQty: true,
        receivedQty: true,
        rejectedQty: true,
        wastedQty: true,
        damagedQty: true,
        lostQty: true,
        jobWorkReturn: { select: { returnDate: true } },
        inspectionLines: { where: { inspection: { cancelledAt: null } }, orderBy: { inspection: { inspectionDate: 'asc' } }, select: { inspectedQty: true, passedQty: true, rejectedQty: true, damagedQty: true } },
        challanLine: { select: { challan: { select: { challanDate: true, expectedBackOn: true, jobWorker: { select: { name: true } } } } } },
      },
    })
    type Acc = { receipts: Set<string>; dayWeight: number; days: number; firstInspected: number; firstPassed: number; received: number; rejected: number; damaged: number; processed: number; loss: number; onTime: number; dated: number }
    const acc = new Map<string, Acc>()
    const get = (w: string) => acc.get(w) ?? (acc.set(w, { receipts: new Set(), dayWeight: 0, days: 0, firstInspected: 0, firstPassed: 0, received: 0, rejected: 0, damaged: 0, processed: 0, loss: 0, onTime: 0, dated: 0 }), acc.get(w)!)
    for (const l of lines) {
      const a = get(l.challanLine.challan.jobWorker.name)
      const back = l.jobWorkReturn.returnDate
      const received = Number(l.receivedQty)
      a.receipts.add(l.returnId)
      a.days += Math.max(0, daysFrom(l.challanLine.challan.challanDate, back)) * Math.max(received, 1)
      a.dayWeight += Math.max(received, 1)
      // First pass: what the first inspection passed of what it looked at.
      const first = l.inspectionLines[0]
      if (first) {
        a.firstInspected += Number(first.inspectedQty)
        a.firstPassed += Number(first.passedQty)
      }
      a.received += received + Number(l.damagedQty)
      a.rejected += Number(l.rejectedQty) + l.inspectionLines.reduce((t, x) => t + Number(x.rejectedQty), 0)
      a.damaged += Number(l.damagedQty) + l.inspectionLines.reduce((t, x) => t + Number(x.damagedQty), 0)
      a.processed += Number(l.consumedQty) - Number(l.unworkedQty)
      a.loss += Number(l.wastedQty) + Number(l.lostQty)
      if (l.challanLine.challan.expectedBackOn) {
        a.dated++
        if (day(back) <= day(l.challanLine.challan.expectedBackOn)) a.onTime++
      }
    }
    // The floor's returns: turnaround from the first challan, failed and damaged pieces, on time against the order's due date.
    const events = await tx.wipEvent.findMany({
      where: { type: 'VENDOR_RETURN', reversedAt: null, ...(inPeriod ? { eventDate: inPeriod } : {}), jobWorkOrder: { source: 'FLOOR', ...(params.jobWorkerId ? { vendorId: params.jobWorkerId } : {}) } },
      select: {
        id: true,
        eventDate: true,
        entries: { select: { bucket: true, qty: true } },
        jobWorkOrder: { select: { expectedBy: true, vendor: { select: { name: true } }, transfers: { where: { cancelledAt: null }, orderBy: { dispatchDate: 'asc' }, take: 1, select: { dispatchDate: true } } } },
      },
    })
    for (const e of events) {
      const o = e.jobWorkOrder!
      const a = get(o.vendor.name)
      const sum = (b: string) => e.entries.filter((x) => x.bucket === b && x.qty > 0).reduce((t, x) => t + x.qty, 0)
      // Done at the outside stage, or (job work Part 6) straight into the next stage of ours (in hand).
      const passed = sum('DONE') + sum('WIP')
      const failed = sum('REJECTED')
      const damaged = sum('DAMAGED')
      const back = passed + failed + damaged
      a.receipts.add(e.id)
      if (o.transfers[0]) {
        a.days += Math.max(0, daysFrom(o.transfers[0].dispatchDate, e.eventDate)) * Math.max(back, 1)
        a.dayWeight += Math.max(back, 1)
      }
      a.firstInspected += back
      a.firstPassed += passed
      a.received += back
      a.rejected += failed
      a.damaged += damaged
      if (o.expectedBy) {
        a.dated++
        if (day(e.eventDate) <= day(o.expectedBy)) a.onTime++
      }
    }
    const pct = (n: number, d: number) => (d > 0 ? n / d : null)
    const all = [...acc.entries()]
      .map(([w, a]) => ({
        jobWorker: w,
        receipts: a.receipts.size,
        turnaround: a.dayWeight ? Math.round((a.days / a.dayWeight) * 10) / 10 : null,
        firstPass: pct(a.firstPassed, a.firstInspected),
        rejection: pct(a.rejected, a.received),
        damage: pct(a.damaged, a.received),
        loss: pct(a.loss, a.processed),
        onTime: pct(a.onTime, a.dated),
      }))
      .sort((a, b) => a.jobWorker.localeCompare(b.jobWorker))
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${all.length} job ${all.length === 1 ? 'worker' : 'workers'} returned goods, ${periodLabel(params).toLowerCase()}.` : `Nothing came back from job workers, ${periodLabel(params).toLowerCase()}.`,
        kpis: [],
        exceptions: [],
        panels: [],
        insights: [],
        caveats: [
          'Turnaround: days from the challan to the receipt, weighted by what came back. Store and Production Floor together.',
          'First-pass yield: what the first inspection passed of what it looked at (the floor: passed of what came back). Rejection and damage: of what came back (damaged-not-returned included). Loss: process loss and lost, of what was worked on.',
          'On time: receipts on or before the challan’s (the floor: the order’s) due back date, of those with one.',
        ],
      },
    }
  },
}

// ─── 6. Charges, and the MSME due list ───────────────────────

export const jobWorkChargesReport: ReportDefinition = {
  id: 'job-work-charges',
  module: 'inventory',
  title: 'Job Work Charges',
  description: 'What each job worker has earned (accrued), what their bills have billed, what is received but not billed, paid, what our debit notes recover from them, and still to pay.',
  filters: [workerFilter],
  columns: [
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 26 },
    { key: 'msme', label: 'MSME', type: 'text', width: 10 },
    { key: 'accrued', label: 'Accrued', type: 'money', total: 'sum' },
    { key: 'billed', label: 'Billed', type: 'money', total: 'sum' },
    { key: 'notBilled', label: 'Received, Not Billed', type: 'money', total: 'sum' },
    { key: 'oldestNotBilled', label: 'Oldest Not Billed (days)', type: 'integer', total: 'none' },
    { key: 'waitingForRate', label: 'Waiting for a Rate', type: 'integer', total: 'sum' },
    { key: 'paid', label: 'Paid', type: 'money', total: 'sum' },
    { key: 'debitNotes', label: 'Debit Notes', type: 'money', total: 'sum' },
    { key: 'outstanding', label: 'Outstanding', type: 'money', total: 'sum' },
  ],
  summary: { title: 'Most received and not billed', columns: ['jobWorker', 'notBilled', 'oldestNotBilled', 'outstanding'], by: 'notBilled', limit: 12 },

  async run({ tx, params, rowCap }) {
    const now = new Date()
    const t = await jobWorkThresholds()
    const charges = await tx.jobWorkCharge.findMany({
      where: { waived: false, ...(params.jobWorkerId ? { jobWorkerId: params.jobWorkerId } : {}) },
      select: {
        jobWorkerId: true,
        chargeDate: true,
        source: true,
        basis: true,
        qty: true,
        rate: true,
        amount: true,
        jobWorker: { select: { name: true, isMsme: true, msmeCategory: true } },
        billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true, amount: true, purchaseInvoiceId: true } },
      },
    })
    const bills = await tx.purchaseInvoice.findMany({
      where: { id: { in: [...new Set(charges.flatMap((c) => c.billings.map((b) => b.purchaseInvoiceId)))] } },
      select: { id: true, supplierId: true, paidAmount: true, balanceAmount: true },
    })
    // Our debit notes on them for job work, not cancelled; one adjusted on a bill is already in that bill's balance.
    const notes = await tx.purchaseNote.findMany({
      where: { jobWorkProposals: { some: {} }, billId: null, status: { notIn: ['CANCELLED', 'REJECTED'] }, ...(params.jobWorkerId ? { supplierId: params.jobWorkerId } : {}) },
      select: { supplierId: true, totalAmount: true, supplier: { select: { name: true, isMsme: true, msmeCategory: true } } },
    })
    type Row = { jobWorker: string; msme: string; accrued: number; billed: number; notBilled: number; oldest: Date | null; waitingForRate: number; paid: number; debitNotes: number; outstanding: number }
    const rows = new Map<string, Row>()
    const rowOf = (id: string, w: { name: string; isMsme: boolean; msmeCategory: unknown }): Row =>
      rows.get(id) ?? { jobWorker: w.name, msme: w.isMsme ? String(w.msmeCategory ?? 'Yes').toLowerCase() : '', accrued: 0, billed: 0, notBilled: 0, oldest: null, waitingForRate: 0, paid: 0, debitNotes: 0, outstanding: 0 }
    for (const c of charges) {
      const r = rowOf(c.jobWorkerId, c.jobWorker)
      if (c.rate == null) r.waitingForRate++
      const billedQty = c.billings.reduce((s, b) => s + Number(b.qty), 0)
      const left = Math.max(0, Number(c.qty) - billedQty)
      // A lump sum's pieces carry its shares only to value the stock: the lump itself is what is earned.
      if (!(c.basis === 'LUMP_SUM' && c.source !== 'LUMP_SUM')) r.accrued += Number(c.amount ?? 0)
      r.billed += c.billings.reduce((s, b) => s + Number(b.amount), 0)
      if (left > 0.0005 && c.rate != null) {
        r.notBilled += left * Number(c.rate)
        if (!r.oldest || c.chargeDate < r.oldest) r.oldest = c.chargeDate
      }
      rows.set(c.jobWorkerId, r)
    }
    for (const b of bills) {
      const r = rows.get(b.supplierId)
      if (!r) continue
      r.paid += Number(b.paidAmount)
      r.outstanding += Number(b.balanceAmount)
    }
    for (const n of notes) {
      const r = rowOf(n.supplierId, n.supplier)
      r.debitNotes += Number(n.totalAmount)
      r.outstanding -= Number(n.totalAmount)
      rows.set(n.supplierId, r)
    }
    const all = [...rows.values()]
      .map((r) => ({
        jobWorker: r.jobWorker,
        msme: r.msme,
        accrued: round2(r.accrued),
        billed: round2(r.billed),
        notBilled: round2(r.notBilled),
        oldestNotBilled: r.oldest ? daysFrom(r.oldest, now) : null,
        waitingForRate: r.waitingForRate,
        paid: round2(r.paid),
        debitNotes: round2(r.debitNotes),
        outstanding: round2(r.outstanding),
      }))
      .sort((a, b) => b.notBilled - a.notBilled)
    const stale = all.filter((r) => (r.oldestNotBilled ?? 0) > t.unbilledDays)
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${rupees(round2(all.reduce((s, r) => s + r.notBilled, 0)))} received and not billed; ${rupees(round2(all.reduce((s, r) => s + r.outstanding, 0)))} billed and still to pay, after debit notes.` : 'No job work charges yet.',
        kpis: [
          { label: 'Accrued', value: all.length ? round2(all.reduce((s, r) => s + r.accrued, 0)) : null, format: 'money', basis: 'earned at the orders’ rates' },
          { label: 'Received, not billed', value: all.length ? round2(all.reduce((s, r) => s + r.notBilled, 0)) : null, format: 'money', basis: 'at the orders’ rates' },
          { label: 'Outstanding', value: all.length ? round2(all.reduce((s, r) => s + r.outstanding, 0)) : null, format: 'money', basis: 'on their job work bills, less debit notes' },
        ],
        exceptions: stale.length ? [{ label: `Not billed for over ${t.unbilledDays} days`, value: stale.length, format: 'integer', basis: 'job workers to ask for their bill', tone: 'warn' }] : [],
        panels: [],
        insights: [],
        caveats: [
          'Accrued: every charge not waived, at the rate it carries (one waiting for a rate counts nothing until it has one); a lump sum counts once. Billed: what their bills billed of them, cancelled bills left out.',
          'Paid is of the job work bills, whole (a bill with other lines counts whole).',
          'Debit notes: our job work debit notes on them (damaged, rejected, lost, excess loss), draft or posted, cancelled ones left out. Outstanding is what their job work bills still owe them less these; below nothing, they owe us.',
          `Oldest not billed: days since the oldest charge still unbilled (alerts after ${t.unbilledDays} days).`,
        ],
      },
    }
  },
}

export const jobWorkMsmeDue: ReportDefinition = {
  id: 'job-work-msme-due',
  module: 'inventory',
  title: 'Job Work: MSME Payments Due',
  description: 'Job work bills of micro and small job workers still unpaid, by due date — 15 days from when the work passed, or up to 45 with a written agreement.',
  filters: [workerFilter],
  columns: [
    { key: 'due', label: 'Due', type: 'badge', width: 12, badges: { LATE: 'Late', SOON: 'In 3 days', OK: 'Later' }, badgeTones: { LATE: 'bad', SOON: 'warn', OK: 'good' } },
    { key: 'billNumber', label: 'Bill', type: 'text', width: 16 },
    { key: 'theirBill', label: 'Their Bill', type: 'text', width: 16 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'category', label: 'MSME', type: 'text', width: 10 },
    { key: 'billDate', label: 'Bill Date', type: 'date', width: 13 },
    { key: 'dueDate', label: 'Due Date', type: 'date', width: 13 },
    { key: 'daysToDue', label: 'Days to Due', type: 'integer', total: 'none' },
    { key: 'balance', label: 'Still to Pay', type: 'money', total: 'sum' },
  ],

  async run({ tx, params, rowCap }) {
    const now = new Date()
    const bills = await tx.purchaseInvoice.findMany({
      where: {
        status: { not: 'CANCELLED' },
        balanceAmount: { gt: 0 },
        supplier: { isMsme: true, ...(params.jobWorkerId ? { id: params.jobWorkerId } : {}) },
        jobWorkChargeBillings: { some: {} },
      },
      orderBy: { dueDate: 'asc' },
      select: { billNumber: true, supplierInvoiceNo: true, billDate: true, dueDate: true, balanceAmount: true, supplier: { select: { name: true, msmeCategory: true } } },
    })
    const all = bills.map((b) => {
      const d = b.dueDate ? daysFrom(now, b.dueDate) : null
      return {
        due: d == null ? 'OK' : d < 0 ? 'LATE' : d <= 3 ? 'SOON' : 'OK',
        billNumber: b.billNumber,
        theirBill: b.supplierInvoiceNo ?? '',
        jobWorker: b.supplier.name,
        category: (b.supplier.msmeCategory ?? '').toString().toLowerCase(),
        billDate: b.billDate,
        dueDate: b.dueDate,
        daysToDue: d,
        balance: round2(Number(b.balanceAmount)),
      }
    })
    const late = all.filter((r) => r.due === 'LATE')
    const soon = all.filter((r) => r.due === 'SOON')
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${late.length} late, ${soon.length} due within 3 days, of ${all.length} unpaid MSME job work bills.` : 'No unpaid job work bill of a micro or small job worker.',
        kpis: [{ label: 'Due within 3 days', value: all.length ? soon.length : null, format: 'integer', basis: 'pay them', tone: soon.length ? 'warn' : 'good' }],
        exceptions: late.length ? [{ label: 'Late MSME payments', value: late.length, format: 'integer', basis: 'interest runs on these (MSMED Act)', tone: 'bad' }] : [],
        panels: [],
        insights: [],
        caveats: ['Micro and small job workers as marked on the supplier. The due date is the bill’s: 15 days from when the work passed, up to 45 with a written agreement (docs/15 §15).'],
      },
    }
  },
}
