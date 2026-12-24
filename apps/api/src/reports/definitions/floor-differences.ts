import { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition } from '../types'
import { dateRangeFilters, istDayEnd, istDayStart, periodLabel } from './shared'
import { contractorLabel, CONTRACTOR_SELECT } from '../../services/sticker/floorCapture'
import { holderNames, WASTE_REF } from '../../services/sticker/custody.service'
import { LAY_REF } from '../../services/sticker/lay.service'
import { HOLDER_EVENT_SELECT, namedHolder } from '../../services/sticker/bundlePage.service'

const r3 = (n: number) => Math.round(n * 1000) / 1000
const PAID: Record<string, string> = { SUPPLIER: 'The supplier', CONTRACTOR: 'The contractor', VENDOR: 'The outside unit', US: 'Us' }
const DECIDED: Record<string, string> = { REWORK: 'Reworked', B_GRADE: 'B-grade', SCRAPPED: 'Written off', DONE: 'Passed as it was', WIP: 'Checked again' }

/**
 * The difference log (docs/16 R33, §4.4, Phase 6): every difference, newest
 * first — fabric short when counted in, damaged or short on a lay, declared
 * waste; pieces rejected at a lay; pieces damaged, rejected or short on the
 * floor — each with where it was found, who held it then, the loss reason and
 * who pays from it, and where it stands now. Rows saved before reasons were
 * kept per row show their words and "Reason not recorded".
 */
export const floorDifferences: ReportDefinition = {
  id: 'floor-differences',
  module: 'production',
  title: 'Floor Differences',
  description:
    'Every difference on the floor, newest first: fabric short at count-in, damaged or short on a lay, declared waste; pieces rejected at a lay, damaged, rejected or short at a stage — where it was found, who held it, why, who pays, and where it stands.',
  filters: [
    ...dateRangeFilters,
    {
      key: 'paidBy',
      label: 'Who pays',
      type: 'select',
      options: [
        { value: 'SUPPLIER', label: 'The supplier' },
        { value: 'CONTRACTOR', label: 'The contractor' },
        { value: 'VENDOR', label: 'The outside unit' },
        { value: 'US', label: 'Us' },
        { value: 'NONE', label: 'No reason named' },
      ],
      emptyLabel: 'Anyone',
    },
    {
      key: 'kind',
      label: 'What',
      type: 'select',
      options: [
        { value: 'FABRIC', label: 'Fabric (rolls)' },
        { value: 'PIECES', label: 'Pieces' },
      ],
      emptyLabel: 'Fabric and pieces',
    },
    { key: 'q', label: 'Sticker or order', type: 'text', help: 'A roll, a bundle, a lay or an order number.' },
  ],
  columns: [
    { key: 'date', label: 'Date', type: 'date', width: 12 },
    { key: 'kind', label: 'What', type: 'badge', width: 10, badges: { FABRIC: 'Fabric', PIECES: 'Pieces' }, badgeTones: { FABRIC: 'info', PIECES: 'normal' } },
    { key: 'difference', label: 'Difference', type: 'text', width: 22 },
    { key: 'sticker', label: 'Sticker', type: 'text', width: 20 },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'where', label: 'Found at', type: 'text', width: 24 },
    { key: 'holder', label: 'Held by', type: 'text', width: 24 },
    // The stage that caused it (Step 5's "Caused at" for a rejection; else where it was found, or the sender's on receiving), and who did that work.
    { key: 'causedAt', label: 'Caused at', type: 'text', width: 18 },
    { key: 'causedBy', label: 'Caused by', type: 'text', width: 22 },
    { key: 'qty', label: 'Qty', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'unit', label: 'Unit', type: 'text', width: 6 },
    { key: 'reason', label: 'Reason', type: 'text', width: 24 },
    { key: 'paidBy', label: 'Who pays', type: 'text', width: 16 },
    { key: 'status', label: 'Where it stands', type: 'text', width: 22 },
    { key: 'document', label: 'Document', type: 'text', width: 16 },
  ],
  pivot: { rows: ['paidBy', 'difference'], values: ['qty'], slicers: ['kind', 'unit'], note: 'Differences by who pays, unit by unit — metres and pieces are never added together.' },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : new Date(0)
    const to = params.to ? istDayEnd(params.to) : new Date()
    const q = (params.q ?? '').trim()
    const want = (kind: 'FABRIC' | 'PIECES') => !params.kind || params.kind === kind
    const rows = [
      ...(want('PIECES') ? await floorRows(tx, from, to, q, rowCap) : []),
      ...(want('PIECES') ? await layRejects(tx, from, to, q, rowCap) : []),
      ...(want('FABRIC') ? await fabricRows(tx, from, to, q, rowCap) : []),
    ]
      .filter((r) => !params.paidBy || r.payer === params.paidBy)
      .sort((a, b) => b.date.getTime() - a.date.getTime())
    const capped = rows.slice(0, rowCap)
    const byUnit = (unit: string) => r3(capped.filter((r) => r.unit === unit).reduce((s, r) => s + r.qty, 0))
    const units = [...new Set(capped.map((r) => r.unit))]
    const payers = ['SUPPLIER', 'CONTRACTOR', 'VENDOR', 'US', 'NONE']
    const waiting = capped.filter((r) => r.status.startsWith('Waiting'))
    // Pieces lost by the stage that caused them, and by who did that work (24 Dec 2026, Step 9).
    const pieceRows = capped.filter((r) => r.unit === 'pcs' && r.causedAt && r.causedAt !== 'Not recorded')
    const rank = (key: 'causedAt' | 'causedBy') => {
      const m = new Map<string, number>()
      for (const r of pieceRows) if (r[key] && r[key] !== '—') m.set(r[key], (m.get(r[key]) ?? 0) + r.qty)
      return [...m.entries()].map(([label, value]) => ({ label, value: r3(value) })).sort((a, b) => b.value - a.value).slice(0, 10)
    }
    const causePanels: Panel[] = [
      { title: 'Pieces lost, by the stage that caused them', question: 'ranking', format: 'qty', points: rank('causedAt') },
      { title: 'Pieces lost, by who did that work', question: 'ranking', format: 'qty', points: rank('causedBy') },
    ]
    const panels: Panel[] = units.map((u) => ({
      title: `Who pays, in ${u}`,
      question: 'composition',
      format: 'qty',
      points: payers
        .map((p) => ({ label: p === 'NONE' ? 'No reason named' : PAID[p], value: r3(capped.filter((r) => r.unit === u && r.payer === p).reduce((s, r) => s + r.qty, 0)), tone: p === 'NONE' ? ('warn' as const) : undefined }))
        .filter((x) => x.value > 0),
    }))
    return {
      rows: capped.map(({ payer: _p, ...r }) => r),
      totalRows: rows.length > capped.length ? rows.length : undefined,
      analysis: {
        headline: capped.length
          ? `${capped.length} differences in ${periodLabel(params) || 'everything on record'}: ${units.map((u) => `${byUnit(u)} ${u}`).join(', ')}.`
          : 'No difference recorded for these filters.',
        kpis: [
          { label: 'Differences', value: capped.length, format: 'integer', basis: 'rows, newest first' },
          ...units.map((u) => ({ label: `In ${u}`, value: byUnit(u), format: 'qty' as const, unit: u, basis: `${capped.filter((r) => r.unit === u).length} rows` })),
          { label: 'With no reason', value: capped.filter((r) => r.payer === 'NONE').length, format: 'integer', basis: 'nobody can be asked to pay', tone: capped.some((r) => r.payer === 'NONE') ? 'warn' : 'good' },
        ],
        exceptions: waiting.length ? [{ label: 'Waiting a decision', value: waiting.length, format: 'integer', basis: 'damaged, rejected or short pieces nobody has decided on yet', tone: 'warn' }] : [],
        panels: [...panels, ...causePanels].filter((p) => p.points.length),
        insights: [],
        caveats: [
          'Metres and pieces are never added together: each unit has its own total.',
          'Who pays comes from the loss reason. Short at count-in is the sender’s or the supplier’s, never the cutter’s.',
          'Rows saved before reasons were kept row by row show their words and "Reason not recorded".',
          'Caused at: for a rejection at a check, the stage named there ("Not recorded" before 24 Dec 2026); for damaged or short pieces on receiving, the stage that sent them; else the stage where they were found.',
          'Undone entries are left out.',
        ],
      },
    }
  },
}

type Row = { date: Date; kind: 'FABRIC' | 'PIECES'; difference: string; sticker: string; mo: string; where: string; holder: string; causedAt: string; causedBy: string; qty: number; unit: string; reason: string; paidBy: string; payer: string; status: string; document: string }
const reasonOf = (r: { name: string; paidBy: string } | null, words: string | null | undefined) =>
  r ? { reason: r.name, paidBy: PAID[r.paidBy] ?? r.paidBy, payer: r.paidBy } : { reason: words ? `Reason not recorded (${words})` : 'Reason not recorded', paidBy: '—', payer: 'NONE' }

/** Pieces damaged, rejected or short on the floor: each +DAMAGED, +REJECTED and +SHORT row of an entry not undone. */
async function floorRows(tx: Prisma.TransactionClient, from: Date, to: Date, q: string, cap: number): Promise<Row[]> {
  const entries = await tx.wipEntry.findMany({
    where: {
      bucket: { in: ['DAMAGED', 'REJECTED', 'SHORT'] },
      qty: { gt: 0 },
      eventType: { not: 'REVERSAL' },
      event: { reversedAt: null, createdAt: { gte: from, lte: to } },
      ...(q ? { OR: [{ bundle: { code: { contains: q, mode: 'insensitive' } } }, { bundle: { mo: { moNumber: { contains: q, mode: 'insensitive' } } } }] } : {}),
    },
    take: cap,
    orderBy: { createdAt: 'desc' },
    select: {
      bundleId: true,
      stepId: true,
      bucket: true,
      qty: true,
      eventType: true,
      causedAtStepId: true,
      bundle: { select: { code: true, mo: { select: { moNumber: true } } } },
      step: { select: { name: true } },
      lossReason: { select: { name: true, paidBy: true } },
      event: {
        select: {
          createdAt: true,
          reason: true,
          personName: true,
          ...CONTRACTOR_SELECT,
          vendor: { select: { name: true } },
          transfer: { select: { transferNumber: true, fromStep: { select: { name: true } } } },
          jobWorkOrder: { select: { orderNumber: true } },
          washLot: { select: { code: true } },
        },
      },
    },
  })
  if (!entries.length) return []
  // Where each lot stands: still waiting, or what was decided for it (and found or written off, for a short).
  const keys = [...new Set(entries.map((e) => `${e.bundleId}|${e.stepId}|${e.bucket}`))]
  const bundleIds = [...new Set(entries.map((e) => e.bundleId))]
  const [balances, later] = await Promise.all([
    tx.wipEntry.groupBy({ by: ['bundleId', 'stepId', 'bucket'], where: { bundleId: { in: bundleIds }, bucket: { in: ['DAMAGED', 'REJECTED', 'SHORT'] } }, _sum: { qty: true } }),
    tx.wipEntry.findMany({
      where: { bundleId: { in: bundleIds }, eventType: { in: ['DECIDE', 'SETTLE'] }, event: { reversedAt: null } },
      select: { eventId: true, bundleId: true, stepId: true, bucket: true, qty: true, event: { select: { type: true } } },
    }),
  ])
  const left = new Map(balances.map((b) => [`${b.bundleId}|${b.stepId}|${b.bucket}`, b._sum.qty ?? 0]))
  const outcome = new Map<string, Map<string, number>>()
  const byEvent = new Map<string, typeof later>()
  for (const l of later) byEvent.set(l.eventId, [...(byEvent.get(l.eventId) ?? []), l])
  for (const list of byEvent.values()) {
    for (const out of list.filter((x) => x.qty < 0 && ['DAMAGED', 'REJECTED', 'SHORT'].includes(x.bucket))) {
      const k = `${out.bundleId}|${out.stepId}|${out.bucket}`
      if (!keys.includes(k)) continue
      for (const into of list.filter((x) => x.qty > 0)) {
        const word = out.bucket === 'SHORT' ? (into.bucket === 'DONE' ? 'Never sent' : into.bucket === 'WIP' ? 'Found' : (DECIDED[into.bucket] ?? 'Moved')) : (DECIDED[into.bucket] ?? 'Moved')
        const m = outcome.get(k) ?? new Map<string, number>()
        m.set(word, (m.get(word) ?? 0) + into.qty)
        outcome.set(k, m)
      }
    }
  }
  const statusOf = (k: string) => {
    const waiting = left.get(k) ?? 0
    const done = [...(outcome.get(k) ?? new Map()).entries()].map(([w, n]) => `${w} ${n}`)
    return waiting > 0 ? `Waiting${done.length ? ` (${done.join(', ')})` : ''}` : done.join(', ') || 'Settled'
  }
  // The stage named as causing a rejection, and who did that bundle's work there: the contractor named when it came in, or on its work.
  const causedIds = [...new Set(entries.map((e) => e.causedAtStepId).filter((x): x is string => !!x))]
  const causedName = new Map((await tx.mOStep.findMany({ where: { id: { in: causedIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]))
  const doneBy = new Map<string, string | null>()
  for (const k of new Set(entries.filter((e) => e.causedAtStepId).map((e) => `${e.bundleId}|${e.causedAtStepId}`))) {
    const [bundleId, stepId] = k.split('|')
    const into = await tx.wipEntry.findMany({
      where: { bundleId, stepId, qty: { gt: 0 }, event: { reversedAt: null } },
      orderBy: { event: { eventDate: 'desc' } },
      take: 10,
      select: { event: { select: HOLDER_EVENT_SELECT } },
    })
    doneBy.set(k, into.map((x) => namedHolder(x.event)).find((n) => n && !n.includes('planned')) ?? into.map((x) => namedHolder(x.event)).find(Boolean) ?? null)
  }
  const WORD: Record<string, string> = { DAMAGED: 'Damaged', REJECTED: 'Rejected', SHORT: 'Short' }
  return entries.map((e) => {
    const atCount = e.eventType === 'RECEIVE' || e.eventType === 'SHORT'
    const r = reasonOf(e.lossReason, e.event.reason)
    return {
      date: e.event.createdAt,
      kind: 'PIECES',
      difference: `${WORD[e.bucket]}${atCount ? ' when received' : e.event.washLot ? ' in the wash' : ''}`,
      sticker: e.bundle.code,
      mo: e.bundle.mo.moNumber,
      where: `${atCount ? 'Received at ' : ''}${e.step.name}${e.event.vendor ? ` (${e.event.vendor.name})` : ''}`,
      // A short at count-in was the sender's; anything else, whoever did the work.
      holder: atCount && e.event.transfer ? `Sent by ${e.event.transfer.fromStep.name}` : (e.event.vendor?.name ?? contractorLabel(e.event) ?? e.event.personName ?? '—'),
      causedAt: e.causedAtStepId
        ? (causedName.get(e.causedAtStepId) ?? '—')
        : e.bucket === 'REJECTED'
          ? 'Not recorded'
          : atCount && e.event.transfer
            ? e.event.transfer.fromStep.name
            : e.step.name,
      causedBy: e.causedAtStepId
        ? (doneBy.get(`${e.bundleId}|${e.causedAtStepId}`) ?? '—')
        : e.bucket === 'REJECTED'
          ? '—'
          : atCount
            ? '—'
            : (e.event.vendor?.name ?? contractorLabel(e.event) ?? e.event.personName ?? '—'),
      qty: e.qty,
      unit: 'pcs',
      ...r,
      status: statusOf(`${e.bundleId}|${e.stepId}|${e.bucket}`),
      document: e.event.transfer?.transferNumber ?? e.event.washLot?.code ?? e.event.jobWorkOrder?.orderNumber ?? '',
    } satisfies Row
  })
}

/** Pieces cut but rejected at a lay (R12): not in any bundle, recorded on the lay by size. */
async function layRejects(tx: Prisma.TransactionClient, from: Date, to: Date, q: string, cap: number): Promise<Row[]> {
  const lays = await tx.cuttingOrder.findMany({
    where: {
      status: { not: 'CANCELLED' },
      // A lay: not an opening cut record, which only ties opening pieces to their order.
      isOpening: false,
      rejectedBreakup: { not: Prisma.DbNull },
      cutDate: { gte: from, lte: to },
      ...(q ? { OR: [{ cutOrderNumber: { contains: q, mode: 'insensitive' } }, { mo: { moNumber: { contains: q, mode: 'insensitive' } } }] } : {}),
    },
    take: cap,
    select: { cutOrderNumber: true, cutDate: true, cutterName: true, rejectedBreakup: true, mo: { select: { moNumber: true } } },
  })
  const sizes = new Map((await tx.size.findMany({ select: { id: true, code: true } })).map((s) => [s.id, s.code]))
  return lays.flatMap((l) =>
    Object.entries((l.rejectedBreakup ?? {}) as Record<string, number>)
      .filter(([, n]) => Number(n) > 0)
      .map(([sizeId, n]) => ({
        date: l.cutDate,
        kind: 'PIECES' as const,
        difference: `Rejected at the lay, size ${sizes.get(sizeId) ?? '—'}`,
        sticker: l.cutOrderNumber,
        mo: l.mo.moNumber,
        where: 'Cutting',
        holder: l.cutterName ?? '—',
        causedAt: 'Cutting',
        causedBy: l.cutterName ?? '—',
        qty: Number(n),
        unit: 'pcs',
        ...reasonOf(null, null),
        status: 'Written off at the lay',
        document: l.cutOrderNumber,
      })),
  )
}

/** Fabric: rolls short when counted in, damaged or short on a lay, declared waste. */
async function fabricRows(tx: Prisma.TransactionClient, from: Date, to: Date, q: string, cap: number): Promise<Row[]> {
  const pkg = q ? { package: { code: { contains: q, mode: 'insensitive' as const } } } : {}
  const [shorts, losses] = await Promise.all([
    tx.packageHandover.findMany({
      where: { status: 'COUNTED', OR: [{ shortQty: { gt: 0 } }, { excessQty: { gt: 0 } }], receivedAt: { gte: from, lte: to }, ...pkg },
      take: cap,
      select: {
        fromKind: true,
        fromId: true,
        toKind: true,
        toId: true,
        shortQty: true,
        excessQty: true,
        settledQty: true,
        receivedAt: true,
        referenceType: true,
        lossReason: { select: { name: true, paidBy: true } },
        mo: { select: { moNumber: true } },
        package: { select: { code: true, item: { select: { uom: { select: { symbol: true } } } } } },
      },
    }),
    tx.stockPackageMove.findMany({
      // A settled hand-over short is its hand-over's row: its write-off is not listed twice.
      where: { type: 'LOSS', referenceType: { in: [LAY_REF, WASTE_REF] }, createdAt: { gte: from, lte: to }, ...pkg },
      take: cap,
      select: {
        qty: true,
        createdAt: true,
        referenceType: true,
        notes: true,
        holderKind: true,
        holderId: true,
        lossReason: { select: { name: true, paidBy: true } },
        package: { select: { code: true, heldForMo: { select: { moNumber: true } }, item: { select: { uom: { select: { symbol: true } } } } } },
      },
    }),
  ])
  const name = await holderNames(tx, [...shorts.map((s) => ({ kind: s.fromKind, id: s.fromId })), ...losses.map((l) => ({ kind: l.holderKind, id: l.holderId }))])
  const settled = (s: (typeof shorts)[number]) => {
    const open = Number(s.shortQty) - Number(s.settledQty)
    return Number(s.excessQty) > 0 ? 'Over: held as found' : open > 0.0005 ? 'Waiting to be settled' : 'Settled'
  }
  return [
    ...shorts.map((s) => ({
      date: s.receivedAt ?? new Date(0),
      kind: 'FABRIC' as const,
      difference: Number(s.excessQty) > 0 ? 'Over at count-in' : 'Short at count-in',
      sticker: s.package.code,
      mo: s.mo?.moNumber ?? '',
      where: 'Count-in',
      // The sender's, never the receiver's (R16).
      holder: `Sent by ${name({ kind: s.fromKind, id: s.fromId })}`,
      causedAt: '',
      causedBy: '',
      qty: r3(Number(s.shortQty) || -Number(s.excessQty)),
      unit: s.package.item.uom?.symbol ?? '',
      ...reasonOf(s.lossReason, null),
      status: settled(s),
      document: '',
    })),
    ...losses.map((l) => ({
      date: l.createdAt,
      kind: 'FABRIC' as const,
      difference: l.referenceType === WASTE_REF ? 'Declared waste' : /short/i.test(l.notes ?? '') ? 'Short on a lay' : 'Damaged on a lay',
      sticker: l.package.code,
      mo: l.package.heldForMo?.moNumber ?? '',
      where: l.referenceType === WASTE_REF ? 'End-bit' : 'Lay',
      holder: name({ kind: l.holderKind, id: l.holderId }),
      causedAt: '',
      causedBy: '',
      qty: r3(-Number(l.qty)),
      unit: l.package.item.uom?.symbol ?? '',
      ...reasonOf(l.lossReason, null),
      status: 'Written off',
      document: (l.notes ?? '').match(/CUT\/\S+/)?.[0] ?? '',
    })),
  ]
}
