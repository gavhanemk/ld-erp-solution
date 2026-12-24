import type { Panel, ReportDefinition } from '../types'
import { PLACE, TERMINAL } from '../../services/wip.service'
import { holderNames } from '../../services/sticker/custody.service'
import { days, oldAfterDays } from './floor-shared'
import { HOLDER_EVENT_SELECT, namedHolder } from '../../services/sticker/bundlePage.service'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * The live WIP map (docs/16 §9): every open sticker on the floor and who
 * holds it, with the days it has been held — each bundle place by place
 * (in hand, done and waiting, on its way, damaged and waiting a decision,
 * at a unit…), and each roll issued to the floor and not yet used up or back
 * in a store. Its pieces are the floor ledger's balances; its rolls, the
 * packages on the floor.
 */
export const liveWipMap: ReportDefinition = {
  id: 'live-wip-map',
  module: 'production',
  title: 'Live WIP Map',
  description: 'Every open sticker on the floor and who holds it: bundles place by place and rolls on the floor, with the days held and those held too long.',
  filters: [
    { key: 'q', label: 'Order or sticker', type: 'text', help: 'An order, a bundle or a roll.' },
    { key: 'stage', label: 'Stage', type: 'text', help: 'Part of a stage’s name.' },
    { key: 'holder', label: 'Held by', type: 'text', help: 'Part of a contractor’s, unit’s or department’s name.' },
    {
      key: 'which',
      label: 'Show',
      type: 'select',
      options: [{ value: 'old', label: 'Only those held too long' }],
      emptyLabel: 'Everything open',
    },
  ],
  columns: [
    { key: 'old', label: 'Held', type: 'badge', width: 10, badges: { OLD: 'Too long', OK: 'In time' }, badgeTones: { OLD: 'warn', OK: 'good' } },
    { key: 'kind', label: 'What', type: 'badge', width: 9, badges: { BUNDLE: 'Bundle', ROLL: 'Roll' }, badgeTones: { BUNDLE: 'normal', ROLL: 'info' } },
    { key: 'sticker', label: 'Sticker', type: 'text', width: 20 },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'stage', label: 'Stage', type: 'text', width: 18 },
    { key: 'where', label: 'Where', type: 'text', width: 22 },
    { key: 'holder', label: 'Held by', type: 'text', width: 24 },
    { key: 'qty', label: 'Qty', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'unit', label: 'Unit', type: 'text', width: 6 },
    { key: 'since', label: 'Since', type: 'date', width: 12 },
    { key: 'days', label: 'Days Held', type: 'qty', total: 'none' },
  ],
  pivot: { rows: ['holder', 'stage'], values: ['qty'], slicers: ['kind', 'unit', 'old'], note: 'What each holder has, stage by stage; pieces and metres apart.' },

  async run({ tx, params, rowCap }) {
    const q = (params.q ?? '').trim().toLowerCase()
    const stageQ = (params.stage ?? '').trim().toLowerCase()
    const holderQ = (params.holder ?? '').trim().toLowerCase()
    const norm = await oldAfterDays()
    const now = new Date()

    // Bundles: the floor ledger's balances, place by place, leaving out what is packed or written off.
    const balances = await tx.wipEntry.groupBy({ by: ['bundleId', 'stepId', 'vendorId', 'bucket'], _sum: { qty: true } })
    const open = balances.filter((b) => (b._sum.qty ?? 0) > 0 && !TERMINAL.includes(b.bucket))
    const [bundles, steps, vendors, lastIn, cameIn] = await Promise.all([
      tx.productionBundle.findMany({ where: { id: { in: [...new Set(open.map((b) => b.bundleId))] } }, select: { id: true, code: true, mo: { select: { moNumber: true, status: true } } } }),
      tx.mOStep.findMany({
        where: { id: { in: [...new Set(open.map((b) => b.stepId))] } },
        select: { id: true, name: true, contractor: { select: { code: true, name: true } }, department: { select: { name: true } } },
      }),
      tx.supplier.findMany({ where: { id: { in: [...new Set(open.map((b) => b.vendorId).filter((v): v is string => !!v))] } }, select: { id: true, name: true } }),
      tx.wipEntry.groupBy({
        by: ['bundleId', 'stepId', 'vendorId', 'bucket'],
        where: { bundleId: { in: [...new Set(open.map((b) => b.bundleId))] }, qty: { gt: 0 }, event: { reversedAt: null } },
        _max: { createdAt: true },
      }),
      // The entry that put the pieces in each place on our floor: who was named there (G2, 24 Dec 2026).
      tx.wipEntry.findMany({
        where: { bundleId: { in: [...new Set(open.map((b) => b.bundleId))] }, vendorId: null, qty: { gt: 0 }, event: { reversedAt: null } },
        orderBy: { createdAt: 'desc' },
        select: { bundleId: true, stepId: true, vendorId: true, bucket: true, event: { select: HOLDER_EVENT_SELECT } },
      }),
    ])
    const bundleOf = new Map(bundles.map((b) => [b.id, b]))
    const stepOf = new Map(steps.map((s) => [s.id, s]))
    const vendorOf = new Map(vendors.map((v) => [v.id, v.name]))
    const key = (x: { bundleId: string; stepId: string; vendorId: string | null; bucket: string }) => `${x.bundleId}|${x.stepId}|${x.vendorId ?? ''}|${x.bucket}`
    const sinceOf = new Map(lastIn.map((x) => [key(x), x._max.createdAt]))
    const eventOf = new Map<string, (typeof cameIn)[number]['event']>()
    for (const x of cameIn) if (!eventOf.has(key(x))) eventOf.set(key(x), x.event)
    const bundleRows = open.map((b) => {
      const bundle = bundleOf.get(b.bundleId)!
      const step = stepOf.get(b.stepId)
      const since = sinceOf.get(key(b)) ?? null
      // Who has them: the unit; else the contractor actually named on the send or count-in, never only the
      // stage's planned one (G2) — that one is said as "planned, not confirmed"; else the department.
      const named = b.vendorId ? null : namedHolder(eventOf.get(key(b)) ?? null)
      const holder = b.vendorId
        ? (vendorOf.get(b.vendorId) ?? 'An outside unit')
        : b.bucket === 'TRANSIT'
          ? `On its way to ${step?.department.name ?? step?.name ?? 'the next stage'}${named ? `, given to ${named}` : ''}`
          : (named ?? step?.department.name ?? '—')
      const held = since ? days(since, now) : null
      return {
        old: held != null && held > norm ? 'OLD' : 'OK',
        kind: 'BUNDLE',
        sticker: bundle.code,
        mo: bundle.mo.moNumber,
        stage: step?.name ?? '',
        where: `${PLACE[b.bucket]} ${step?.name ?? ''}`.trim(),
        holder,
        qty: b._sum.qty ?? 0,
        unit: 'pcs',
        since,
        days: held,
      }
    })

    // Rolls issued to the floor and not yet used up or back in a store.
    const rolls = await tx.stockPackage.findMany({
      where: { status: 'ON_FLOOR' },
      select: { code: true, qty: true, holderKind: true, holderId: true, heldSince: true, heldForMo: { select: { moNumber: true } }, item: { select: { name: true, uom: { select: { symbol: true } } } } },
    })
    const name = await holderNames(tx, rolls.map((r) => ({ kind: r.holderKind, id: r.holderId })))
    const rollRows = rolls.map((r) => {
      const held = r.heldSince ? days(r.heldSince, now) : null
      return {
        old: held != null && held > norm ? 'OLD' : 'OK',
        kind: 'ROLL',
        sticker: r.code,
        mo: r.heldForMo?.moNumber ?? '',
        stage: 'Cutting',
        where: r.item.name,
        holder: name({ kind: r.holderKind, id: r.holderId }),
        qty: r3(Number(r.qty)),
        unit: r.item.uom?.symbol ?? '',
        since: r.heldSince,
        days: held,
      }
    })

    const all = [...bundleRows, ...rollRows]
      .filter((r) => !q || r.sticker.toLowerCase().includes(q) || r.mo.toLowerCase().includes(q))
      .filter((r) => !stageQ || r.stage.toLowerCase().includes(stageQ))
      .filter((r) => !holderQ || r.holder.toLowerCase().includes(holderQ))
      .filter((r) => params.which !== 'old' || r.old === 'OLD')
      .sort((a, b) => (b.days ?? 0) - (a.days ?? 0))
    const pieces = all.filter((r) => r.kind === 'BUNDLE').reduce((s, r) => s + r.qty, 0)
    const metres = r3(all.filter((r) => r.kind === 'ROLL').reduce((s, r) => s + r.qty, 0))
    const old = all.filter((r) => r.old === 'OLD')
    const byHolder = new Map<string, number>()
    for (const r of all.filter((x) => x.kind === 'BUNDLE')) byHolder.set(r.holder, (byHolder.get(r.holder) ?? 0) + r.qty)
    const panels: Panel[] = [
      { title: 'Pieces held, by holder', question: 'ranking', format: 'integer', points: [...byHolder.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 12) },
    ]
    return {
      rows: all.slice(0, rowCap),
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length ? `${new Set(all.filter((r) => r.kind === 'BUNDLE').map((r) => r.sticker)).size} bundles (${pieces} pieces) and ${all.filter((r) => r.kind === 'ROLL').length} rolls open on the floor; ${old.length} held too long.` : 'Nothing is open on the floor.',
        kpis: [
          { label: 'Pieces on the floor', value: pieces, format: 'integer', basis: 'in bundles, every place but packed and written off' },
          { label: 'Fabric on the floor', value: metres, format: 'qty', basis: 'on rolls issued and not used up or returned' },
          { label: 'Held too long', value: old.length, format: 'integer', basis: `more than ${norm} days (Settings → Preferences)`, tone: old.length ? 'warn' : 'good' },
        ],
        panels: panels.filter((p) => p.points.length),
        insights: old.slice(0, 5).map((r) => `${r.sticker}: ${r.qty} ${r.unit} ${r.where.toLowerCase()} with ${r.holder}, ${r.days} days.`),
        caveats: ['A bundle in two places has a row for each.', 'Days held run from the last time pieces arrived at that place.', 'Rolls are those of categories kept tracked after issue.'],
      },
    }
  },
}
