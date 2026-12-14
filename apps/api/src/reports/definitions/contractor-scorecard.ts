import type { Panel, ReportDefinition } from '../types'
import { istDayEnd, istDayStart } from './shared'
import { stageTimes } from './floor-shared'
import { getNumericPreference } from '../../lib/preferences'

/** A share as the report engine takes it: a fraction, 0.2 for 20%; null with nothing to divide by. */
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null)
const r3 = (n: number) => Math.round(n * 1000) / 1000
const CONFIRMED = ['SIGNED_IN', 'PICKED'] as const

/** The first and last day of this month, in the mill's time, as YYYY-MM-DD. */
function thisMonth() {
  const ist = new Date(Date.now() + 5.5 * 3_600_000)
  const y = ist.getUTCFullYear()
  const m = ist.getUTCMonth()
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) }
}

/**
 * Contractor scorecard (docs/16 §9, R34; owner, 12 Dec 2026), for a month:
 * for each contractor, the pieces and metres they handled, how much was on
 * time, damaged, rejected, short and sent for rework, fabric lost on their
 * lays against the cutting norm, and the differences they pay for. Only work
 * confirmed as theirs is scored — signed in on their own phone, or picked by
 * a supervisor. Work recorded under a step's planned contractor with nobody
 * named is shown apart, as "planned, not confirmed", and never scored.
 */
export const contractorScorecard: ReportDefinition = {
  id: 'contractor-scorecard',
  module: 'production',
  title: 'Contractor Scorecard',
  description:
    'Month by month, each contractor’s confirmed work: pieces and metres handled, on time, damaged, rejected, short and rework rates, fabric lost on their lays against the norm, and the differences they pay for. Work only planned to them, never confirmed, is shown apart and not scored.',
  filters: [
    { key: 'from', label: 'From', type: 'date', help: 'Blank: the start of this month' },
    { key: 'to', label: 'To', type: 'date', help: 'Blank: the end of this month' },
  ],
  columns: [
    { key: 'contractor', label: 'Contractor', type: 'text', width: 26 },
    { key: 'processes', label: 'Processes', type: 'text', width: 20 },
    { key: 'pieces', label: 'Pieces Handled', type: 'integer', total: 'sum' },
    { key: 'metres', label: 'Fabric Laid', type: 'qty', unit: 'mtr', total: 'sum' },
    { key: 'onTime', label: 'On Time', type: 'percent', total: 'none' },
    { key: 'damagePct', label: 'Damaged', type: 'percent', total: 'none' },
    { key: 'rejectPct', label: 'Rejected', type: 'percent', total: 'none' },
    { key: 'shortPct', label: 'Short', type: 'percent', total: 'none' },
    { key: 'reworkPct', label: 'Rework', type: 'percent', total: 'none' },
    { key: 'fabricLossPct', label: 'Fabric Lost', type: 'percent', total: 'none' },
    { key: 'normPct', label: 'Loss Norm', type: 'percent', total: 'none' },
    { key: 'theirs', label: 'Pieces They Pay For', type: 'integer', total: 'sum' },
    { key: 'theirsMetres', label: 'Metres They Pay For', type: 'qty', unit: 'mtr', total: 'sum' },
    { key: 'planned', label: 'Planned, Not Confirmed', type: 'integer', total: 'sum' },
  ],

  async run({ tx, params, rowCap }) {
    const month = thisMonth()
    const from = istDayStart(params.from || month.from)
    const to = istDayEnd(params.to || month.to)
    const [contractors, entries, lays, norm, theirLosses, times] = await Promise.all([
      tx.contractor.findMany({ select: { id: true, code: true, name: true, operationIds: true }, orderBy: { code: 'asc' } }),
      // Pieces out of hand into an outcome: work recorded, a unit's return (it has no contractor), straight on.
      tx.wipEntry.findMany({
        where: { qty: { gt: 0 }, eventType: 'PROCESS', bucket: { in: ['DONE', 'DAMAGED', 'REJECTED', 'REWORK', 'B_GRADE', 'SHORT'] }, event: { reversedAt: null, createdAt: { gte: from, lte: to }, contractorId: { not: null } } },
        select: { qty: true, bucket: true, lossReason: { select: { paidBy: true } }, event: { select: { contractorId: true, contractorSource: true } } },
      }),
      // Their lays: the cut's contractor, with the rolls laid on it.
      tx.wipEvent.findMany({
        where: { type: 'CUT', reversedAt: null, createdAt: { gte: from, lte: to }, contractorId: { not: null } },
        select: { contractorId: true, contractorSource: true, cuttingOrder: { select: { status: true, layRolls: { select: { usedQty: true, damageQty: true, shortQty: true } } } } },
      }),
      tx.operation.findFirst({ where: { kind: 'CUTTING', isActive: true }, select: { defaultLossNormPct: true } }),
      // Fabric they pay for: losses on their rolls whose reason says so.
      tx.stockPackageMove.findMany({
        where: { type: 'LOSS', createdAt: { gte: from, lte: to }, holderKind: 'CONTRACTOR', lossReason: { paidBy: 'CONTRACTOR' } },
        select: { holderId: true, qty: true },
      }),
      stageTimes(tx, { from, to, cap: 100_000 }),
    ])
    const ops = new Map((await tx.operation.findMany({ select: { id: true, name: true } })).map((o) => [o.id, o.name]))
    // The cutting process's own norm, else the default process loss norm (Settings → Preferences), as job work's.
    const normPct = (norm?.defaultLossNormPct != null ? Number(norm.defaultLossNormPct) : await getNumericPreference('jobWorkLossNormPct', 1)) / 100

    const rows = contractors.map((c) => {
      const mine = entries.filter((e) => e.event.contractorId === c.id)
      const confirmed = mine.filter((e) => (CONFIRMED as readonly string[]).includes(e.event.contractorSource ?? ''))
      const planned = mine.filter((e) => e.event.contractorSource === 'PLANNED').reduce((s, e) => s + e.qty, 0)
      const of = (b: string) => confirmed.filter((e) => e.bucket === b).reduce((s, e) => s + e.qty, 0)
      const pieces = confirmed.reduce((s, e) => s + e.qty, 0)
      const myLays = lays.filter((l) => l.contractorId === c.id && (CONFIRMED as readonly string[]).includes(l.contractorSource ?? '') && l.cuttingOrder?.status !== 'CANCELLED')
      const rolls = myLays.flatMap((l) => l.cuttingOrder?.layRolls ?? [])
      const used = r3(rolls.reduce((s, r) => s + Number(r.usedQty), 0))
      const lost = r3(rolls.reduce((s, r) => s + Number(r.damageQty) + Number(r.shortQty), 0))
      const label = `${c.code} ${c.name}`
      const timed = times.filter((t) => t.workedBy.includes(label) && (t.status === 'ON_TIME' || t.status === 'LATE'))
      return {
        contractor: label,
        processes: c.operationIds.map((id) => ops.get(id)).filter(Boolean).join(', '),
        pieces,
        metres: used,
        onTime: pct(timed.filter((t) => t.status === 'ON_TIME').length, timed.length),
        damagePct: pct(of('DAMAGED'), pieces),
        rejectPct: pct(of('REJECTED'), pieces),
        shortPct: pct(of('SHORT'), pieces),
        reworkPct: pct(of('REWORK'), pieces),
        fabricLossPct: pct(lost, used + lost),
        normPct: used ? normPct : null,
        theirs: confirmed.filter((e) => e.lossReason?.paidBy === 'CONTRACTOR').reduce((s, e) => s + e.qty, 0),
        theirsMetres: r3(-theirLosses.filter((m) => m.holderId === c.id).reduce((s, m) => s + Number(m.qty), 0)),
        planned,
        _active: pieces + used + planned > 0,
      }
    })
    const active = rows.filter((r) => r._active).map(({ _active, ...r }) => r)
    const unconfirmed = active.reduce((s, r) => s + r.planned, 0)
    const scored = active.reduce((s, r) => s + r.pieces, 0)
    const overNorm = active.filter((r) => r.fabricLossPct != null && r.normPct != null && r.fabricLossPct > r.normPct)
    const panels: Panel[] = [
      { title: 'Confirmed pieces handled', question: 'ranking', format: 'integer', points: active.filter((r) => r.pieces > 0).map((r) => ({ label: r.contractor, value: r.pieces })).sort((a, b) => b.value - a.value).slice(0, 12) },
      {
        title: 'Damaged + rejected (% of their pieces)',
        question: 'ranking',
        format: 'percent',
        points: active.filter((r) => r.pieces > 0).map((r) => ({ label: r.contractor, value: (r.damagePct ?? 0) + (r.rejectPct ?? 0), tone: 'warn' as const })).filter((p) => p.value > 0).sort((a, b) => b.value - a.value).slice(0, 12),
      },
    ]
    return {
      rows: active.slice(0, rowCap),
      analysis: {
        headline: active.length
          ? `${active.length} contractors worked from ${params.from || month.from} to ${params.to || month.to}: ${scored} pieces confirmed as theirs${unconfirmed ? `, ${unconfirmed} only planned to them` : ''}.`
          : 'No contractor’s work was recorded in these dates.',
        kpis: [
          { label: 'Contractors', value: active.length, format: 'integer', basis: 'with work in these dates' },
          { label: 'Pieces scored', value: scored, format: 'integer', basis: 'signed in or picked: confirmed as theirs' },
          { label: 'Planned, not confirmed', value: unconfirmed, format: 'integer', basis: 'not scored: nobody named who did it', tone: unconfirmed ? 'warn' : 'good' },
        ],
        exceptions: overNorm.length ? [{ label: 'Fabric lost above the norm', value: overNorm.length, format: 'integer', basis: overNorm.map((r) => r.contractor).slice(0, 3).join(', '), tone: 'warn' }] : [],
        panels: panels.filter((p) => p.points.length),
        insights: overNorm.slice(0, 5).map((r) => `${r.contractor}: ${Math.round(r.fabricLossPct! * 1000) / 10}% of their fabric lost on lays, against a norm of ${Math.round(r.normPct! * 1000) / 10}%.`),
        caveats: [
          'Only work confirmed as theirs is scored: signed in on their own phone, or picked by a supervisor. Work under a step’s planned contractor with nobody named is in "Planned, Not Confirmed" and counts nowhere else.',
          'On time is their bundles’ stages finished within the process’s normal turnaround, or the days-held setting where it names none.',
          'What they pay for comes from the loss reason. A unit’s work is on its job work order, not here.',
          'With no dates, this month (the period line then reads "Everything on record").',
        ],
      },
    }
  },
}
