import type { Panel, ReportDefinition } from '../types'
import { withSections } from '../sections'
import { dateRangeFilters, istDayEnd, istDayStart, periodLabel } from './shared'
import { workFigures, type FigureStep } from '../../services/floor.service'
import { contractorLabel, CONTRACTOR_SELECT } from '../../services/sticker/floorCapture'
import { entryMethod } from '../../services/sticker/paperCards.service'
import { stageTimes, weekOf } from './floor-shared'

/** A share as the report engine takes it: a fraction, 0.2 for 20%; null with nothing to divide by. */
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null)

/**
 * Stage yield (docs/16 §9): order by order and stage by stage, what came in
 * and what became of it — done, damaged, rejected, rework, B-grade, short —
 * with what is still there. Yield is done ÷ in. Read off the floor ledger
 * through the same figures the stage sheets show, so in hand, waiting and
 * short agree with the balances — less opening stock put on the floor
 * (spec 2026-12-15 §7), which is not the floor's work: opening pieces are
 * never cut, done, rejected or B-grade, nor passed at the stages before their
 * own. Those placed in hand at a stage (not cutting) are work still to do
 * there, done after go-live: they count as in at that stage (ruling, 15 Dec
 * 2026), so done never runs ahead of in. Work done on them since counts.
 */
const stageYield: ReportDefinition = {
  id: 'floor-performance',
  module: 'production',
  title: 'Stage Yield',
  description: 'Order by order and stage by stage: pieces in, done, damaged, rejected, rework, B-grade, short and still there; yield is done ÷ in.',
  filters: [
    { key: 'q', label: 'Order', type: 'text', help: 'A manufacturing order number.' },
    {
      key: 'which',
      label: 'Orders',
      type: 'select',
      options: [
        { value: 'open', label: 'Still being made' },
        { value: 'all', label: 'Every order' },
      ],
      emptyLabel: 'Still being made',
    },
  ],
  columns: [
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'styles', label: 'Styles', type: 'text', width: 22 },
    { key: 'stage', label: 'Stage', type: 'text', width: 20 },
    { key: 'received', label: 'In', type: 'integer', total: 'sum' },
    { key: 'done', label: 'Done', type: 'integer', total: 'sum' },
    { key: 'damaged', label: 'Damaged', type: 'integer', total: 'sum' },
    { key: 'rejected', label: 'Rejected', type: 'integer', total: 'sum' },
    { key: 'rework', label: 'Rework', type: 'integer', total: 'sum' },
    { key: 'bGrade', label: 'B-grade', type: 'integer', total: 'sum' },
    { key: 'short', label: 'Short Now', type: 'integer', total: 'sum' },
    { key: 'inHand', label: 'In Hand', type: 'integer', total: 'sum' },
    { key: 'atUnit', label: 'At a Unit', type: 'integer', total: 'sum' },
    { key: 'waiting', label: 'Done, to Send On', type: 'integer', total: 'sum' },
    { key: 'yield', label: 'Yield', type: 'percent', total: 'none' },
  ],
  pivot: { rows: 'stage', values: ['received', 'done', 'damaged', 'rejected'], note: 'Stages across the orders.' },

  async run({ tx, params, rowCap }) {
    const q = (params.q ?? '').trim()
    const mos = await tx.manufacturingOrder.findMany({
      where: {
        steps: { some: {} },
        ...(params.which === 'all' ? {} : { status: { notIn: ['DRAFT', 'COMPLETED', 'CLOSED'] } }),
        ...(q ? { moNumber: { contains: q, mode: 'insensitive' } } : {}),
      },
      take: 300,
      orderBy: { moNumber: 'asc' },
      select: {
        id: true,
        moNumber: true,
        totalPlannedQty: true,
        lines: { select: { style: { select: { code: true } } } },
        steps: { orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } },
      },
    })
    const rows: Array<Record<string, unknown> & { received: number; done: number; damaged: number; rejected: number }> = []
    // Opening pieces placed in hand at go-live, counted in "in" where they were placed.
    let openingIn = 0
    for (const mo of mos) {
      const figs = (await workFigures(tx, mo.id, mo.steps as FigureStep[], mo.totalPlannedQty)).figures
      openingIn += figs.reduce((t, f) => t + f.openedIn, 0)
      for (const f of figs) {
        const s = mo.steps.find((x) => x.id === f.stepId)!
        // An outside stage is not our floor's work (job work Part 6): its yield is the job worker's.
        if (s.execution === 'OUTSOURCED') continue
        const g = f
        rows.push({
          mo: mo.moNumber,
          styles: [...new Set(mo.lines.map((l) => l.style.code))].join(', '),
          stage: s.name,
          received: g.received,
          done: g.completed,
          damaged: g.damaged,
          rejected: g.rejected,
          rework: g.rework,
          bGrade: g.bGrade,
          short: g.short,
          inHand: g.inHand,
          atUnit: g.atVendor,
          waiting: g.waiting,
          yield: pct(g.completed, g.received),
        })
      }
      if (rows.length >= rowCap) break
    }
    const sum = (k: 'received' | 'done' | 'damaged' | 'rejected') => rows.reduce((s, r) => s + r[k], 0)
    const worst = [...rows].filter((r) => r.received > 0 && (r.damaged as number) + (r.rejected as number) > 0).sort((a, b) => (b.damaged + b.rejected) / b.received - (a.damaged + a.rejected) / a.received)
    const byStage = new Map<string, { in: number; bad: number }>()
    for (const r of rows) {
      const s = byStage.get(r.stage as string) ?? { in: 0, bad: 0 }
      s.in += r.received
      s.bad += r.damaged + r.rejected
      byStage.set(r.stage as string, s)
    }
    const panels: Panel[] = [
      {
        title: 'Damaged and rejected by stage (% of what came in)',
        question: 'ranking',
        format: 'percent',
        points: [...byStage.entries()].filter(([, s]) => s.in > 0 && s.bad > 0).map(([label, s]) => ({ label, value: s.bad / s.in, tone: 'warn' as const })).sort((a, b) => b.value - a.value).slice(0, 10),
      },
    ]
    return {
      rows: rows.slice(0, rowCap),
      analysis: {
        headline: rows.length ? `${mos.length} orders, ${rows.length} stages: ${sum('done')} pieces done of ${sum('received')} in.` : 'No order with a route matches.',
        kpis: [
          {
            label: 'Pieces in',
            value: sum('received'),
            format: 'integer',
            basis: `across every stage of these orders${openingIn ? `; includes ${openingIn} opening ${openingIn === 1 ? 'piece' : 'pieces'} placed in hand at go-live` : ''}`,
          },
          { label: 'Done', value: sum('done'), format: 'integer', basis: 'pieces' },
          { label: 'Damaged and rejected', value: sum('damaged') + sum('rejected'), format: 'integer', basis: 'pieces', tone: sum('damaged') + sum('rejected') ? 'warn' : 'good' },
          { label: 'Yield', value: pct(sum('done'), sum('received')), format: 'percent', basis: 'done ÷ in, every stage together' },
        ],
        panels: panels.filter((p) => p.points.length),
        insights: worst.slice(0, 5).map((r) => `${r.mo} at ${r.stage}: ${r.damaged + r.rejected} of ${r.received} damaged or rejected.`),
        caveats: [
          'A piece is counted in at each stage it reaches: the in column of an order adds up its stages, not its pieces.',
          'Rework put right is counted done then — not twice.',
          'Cutting’s "in" is what was cut.',
          'Opening pieces placed in hand at a stage at go-live count as in there: the floor does that work after go-live. Opening pieces are never counted as cut, done, rejected or B-grade.',
        ],
      },
    }
  },
}

const STATUS = { ON_TIME: 'On time', LATE: 'Late', OPEN: 'Still there', OPEN_LATE: 'Still there, late', NO_DUE: 'No due date' }
const DUE_FROM = { SEND: 'Its card or challan', ORDER: 'Job work order' }

/**
 * Turnaround (docs/16 §9): bundle by bundle at each stage, the time on the
 * way (sent → counted in) and the work (counted in → sent on; at a unit, sent
 * → back). Late (owner, 24 Dec 2026, decision 8): against the due date on its
 * own card or challan — filled from the process's normal days when it was sent —
 * else at a unit its job work order's. With none, never late: only its days.
 */
const turnaround: ReportDefinition = {
  id: 'floor-performance-turnaround',
  module: 'production',
  title: 'Turnaround',
  description: 'Bundle by bundle at each stage: days on the way and days at work, against the due date on its own card or challan (or at a unit, its job work order’s). With no due date it is never late: its days show how long it has been out.',
  filters: [...dateRangeFilters, { key: 'q', label: 'Order or bundle', type: 'text' }],
  columns: [
    { key: 'status', label: 'Result', type: 'badge', width: 14, badges: STATUS, badgeTones: { ON_TIME: 'good', LATE: 'bad', OPEN: 'info', OPEN_LATE: 'warn', NO_DUE: 'neutral' } },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'bundle', label: 'Bundle', type: 'text', width: 20 },
    { key: 'stage', label: 'Stage', type: 'text', width: 18 },
    { key: 'unit', label: 'Unit', type: 'text', width: 18 },
    { key: 'sent', label: 'Sent', type: 'date', width: 12 },
    { key: 'countedIn', label: 'Counted In', type: 'date', width: 12 },
    { key: 'done', label: 'Sent On / Back', type: 'date', width: 12 },
    { key: 'transitDays', label: 'Days on the Way', type: 'qty', total: 'none' },
    { key: 'workDays', label: 'Days at Work', type: 'qty', total: 'none' },
    { key: 'due', label: 'Due', type: 'date', width: 12 },
    { key: 'dueFrom', label: 'Due by', type: 'text', width: 16 },
    { key: 'workedBy', label: 'Worked by', type: 'text', width: 22 },
  ],
  pivot: { rows: 'stage', values: ['workDays'], slicers: ['status'], note: 'Days at work, stage by stage.' },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : new Date(0)
    const to = params.to ? istDayEnd(params.to) : new Date()
    const times = await stageTimes(tx, { from, to, q: (params.q ?? '').trim() || undefined, cap: rowCap })
    const finished = times.filter((t) => t.status === 'ON_TIME' || t.status === 'LATE')
    const late = times.filter((t) => t.status === 'LATE' || t.status === 'OPEN_LATE')
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null)
    const byStage = new Map<string, number[]>()
    for (const t of finished) byStage.set(t.step, [...(byStage.get(t.step) ?? []), t.workDays ?? 0])
    return {
      rows: times.map((t) => ({ ...t, stage: t.step, unit: t.unit ?? '', dueFrom: t.dueFrom ? DUE_FROM[t.dueFrom] : '', workedBy: t.workedBy.join(', ') })),
      analysis: {
        headline: times.length ? `${times.length} bundle-stages in ${periodLabel(params) || 'everything on record'}: ${late.length} late.` : 'No bundle reached a stage in these dates.',
        kpis: [
          { label: 'On time', value: pct(finished.filter((t) => t.status === 'ON_TIME').length, finished.length), format: 'percent', basis: `of ${finished.length} finished at their stage` },
          { label: 'Days at work', value: avg(finished.map((t) => t.workDays ?? 0)), format: 'days', basis: 'average, finished ones' },
          { label: 'Days on the way', value: avg(times.map((t) => t.transitDays).filter((x): x is number => x != null)), format: 'days', basis: 'average, sent to counted in, on our floor' },
          { label: 'Late, still there', value: times.filter((t) => t.status === 'OPEN_LATE').length, format: 'integer', basis: 'bundles past due at their stage', tone: times.some((t) => t.status === 'OPEN_LATE') ? 'bad' : 'good' },
        ],
        exceptions: times.some((t) => t.status === 'NO_DUE')
          ? [{ label: 'No due date', value: times.filter((t) => t.status === 'NO_DUE').length, format: 'integer', basis: 'sent with no due date, so never late: their days show how long they have been out', tone: 'warn' }]
          : [],
        panels: [
          {
            title: 'Average days at work by stage',
            question: 'ranking',
            format: 'qty',
            points: [...byStage.entries()].map(([label, xs]) => ({ label, value: avg(xs) ?? 0 })).sort((a, b) => b.value - a.value).slice(0, 10),
          },
        ].filter((p) => p.points.length) as Panel[],
        insights: late.slice(0, 5).map((t) => `${t.bundle} at ${t.step}${t.unit ? ` (${t.unit})` : ''}: ${t.workDays} days${t.status === 'OPEN_LATE' ? ', still there' : ''}.`),
        caveats: [
          'Times run from when each entry was saved, on the server’s clock.',
          'At an outside unit a stage is late after its job work order’s due date; one with no due date is never late and is listed apart.',
          'On our floor it is late after the process’s normal turnaround (Masters → Processes), or the days-held setting (Settings → Preferences) where the process names none.',
          'Undone entries are left out.',
        ],
      },
    }
  },
}

/**
 * How entries were made (docs/16 §22, in place of the scan rate): floor entries by the way they
 * were made — the contractor's phone, a scan on the floor, a paper card typed in by the office,
 * or typed with no scan — week by week, stage by stage and person by person.
 */
const entryMethods: ReportDefinition = {
  id: 'floor-performance-entries',
  module: 'production',
  title: 'How Entries Were Made',
  description: "Week by week, stage by stage and person by person: floor entries made on the contractor's phone, by a scan on the floor, from a paper card, or typed.",
  filters: [...dateRangeFilters],
  columns: [
    { key: 'week', label: 'Week of', type: 'date', width: 12 },
    { key: 'stage', label: 'Stage', type: 'text', width: 20 },
    { key: 'person', label: 'Person', type: 'text', width: 26 },
    { key: 'entries', label: 'Entries', type: 'integer', total: 'sum' },
    { key: 'phone', label: 'Phone', type: 'integer', total: 'sum' },
    { key: 'scan', label: 'Floor Scan', type: 'integer', total: 'sum' },
    { key: 'paper', label: 'Paper', type: 'integer', total: 'sum' },
    { key: 'typed', label: 'Typed', type: 'integer', total: 'sum' },
  ],
  pivot: { rows: ['week', 'stage'], values: ['entries', 'phone', 'scan', 'paper', 'typed'], note: 'Entries by week and stage, by the way they were made.' },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : new Date(Date.now() - 90 * 86_400_000)
    const to = params.to ? istDayEnd(params.to) : new Date()
    const events = await tx.wipEvent.findMany({
      where: { createdAt: { gte: from, lte: to }, reversedAt: null, type: { notIn: ['REVERSAL', 'CUT', 'OPENING', 'JOB_WORK_IN'] } },
      take: 50_000,
      select: { createdAt: true, scanned: true, cardEntryId: true, ...CONTRACTOR_SELECT, createdBy: { select: { name: true } }, step: { select: { name: true } } },
    })
    type Group = { week: string; stage: string; person: string; entries: number; phone: number; scan: number; paper: number; typed: number }
    const groups = new Map<string, Group>()
    const key = { phone: 'phone', 'floor scan': 'scan', paper: 'paper', typed: 'typed' } as const
    const all = { phone: 0, scan: 0, paper: 0, typed: 0 }
    for (const e of events) {
      const person = contractorLabel(e) ?? e.createdBy.name
      const k = `${weekOf(e.createdAt)}|${e.step?.name ?? ''}|${person}`
      const g = groups.get(k) ?? { week: weekOf(e.createdAt), stage: e.step?.name ?? '—', person, entries: 0, phone: 0, scan: 0, paper: 0, typed: 0 }
      const how = key[entryMethod(e)]
      g.entries++
      g[how]++
      all[how]++
      groups.set(k, g)
    }
    const rows = [...groups.values()].sort((a, b) => b.week.localeCompare(a.week) || a.stage.localeCompare(b.stage) || a.person.localeCompare(b.person)).map((g) => ({ ...g, week: new Date(g.week) }))
    const weeks = [...new Set(rows.map((r) => r.week.toISOString().slice(0, 10)))].sort()
    const total = events.length
    const share = (n: number) => (total ? `${Math.round((n / total) * 1000) / 10}%` : '0%')
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: total
          ? `Of ${total} floor entries: ${share(all.phone)} on a contractor's phone, ${share(all.scan)} by a floor scan, ${share(all.paper)} from paper cards and ${share(all.typed)} typed.`
          : 'No floor entry in these dates.',
        kpis: [
          { label: 'Phone', value: pct(all.phone, total), format: 'percent', basis: `${all.phone} of ${total} entries` },
          { label: 'Floor scan', value: pct(all.scan, total), format: 'percent', basis: `${all.scan} of ${total} entries` },
          { label: 'Paper card', value: pct(all.paper, total), format: 'percent', basis: `${all.paper} of ${total} entries` },
          { label: 'Typed', value: pct(all.typed, total), format: 'percent', basis: `${all.typed} of ${total} entries` },
        ],
        trend: weeks.length
          ? {
              title: 'Paper card entries by week',
              valueLabel: 'Entries from paper cards',
              format: 'integer',
              points: weeks.map((w) => ({ label: w, value: rows.filter((r) => r.week.toISOString().slice(0, 10) === w).reduce((s, r) => s + r.paper, 0) })),
            }
          : undefined,
        panels: [],
        insights: [],
        caveats: [
          "Phone: the contractor's own login. Floor scan: every bundle on it was scanned by a supervisor or the office. Paper: typed in from a work card. Typed: none of these.",
          'Cuttings are left out: a lay makes its bundles, it does not scan them.',
          'With no dates, the last 90 days.',
        ],
      },
    }
  },
}

export const floorPerformance = withSections(
  {
    id: 'floor-performance',
    module: 'production',
    title: 'Floor Performance',
    description: 'How the floor did: stage yield (done ÷ in, with every loss), turnaround (days on the way and at work against due), and how its entries were made — phone, floor scan, paper card or typed.',
  },
  [
    { key: 'yield', label: 'Stage yield', report: stageYield },
    { key: 'turnaround', label: 'Turnaround', report: turnaround },
    { key: 'entries', label: 'How entries were made', report: entryMethods },
  ],
)
