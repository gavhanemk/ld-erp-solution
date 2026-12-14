import type { Prisma } from '@prisma/client'
import type { ReportDefinition } from '../types'
import { cardCode, cardSettings } from '../../services/sticker/paperCards.service'
import { floorDays } from '../../services/sticker/floorDays'

type Tx = Prisma.TransactionClient

const DAY = 86_400_000

/**
 * Work cards still open (docs/16 §22): each card sent to an in-house step whose bundles have not all
 * moved on — on their way, or in hand there. With how long, whose, and how much is still out.
 */
async function openCardRows(tx: Tx, opts: { stepIds?: string[] } = {}) {
  const transfers = await tx.processTransfer.findMany({
    where: { status: { not: 'CANCELLED' }, vendorId: null, toStep: { kind: { not: 'CUTTING' } }, ...(opts.stepIds ? { toStepId: { in: opts.stepIds } } : {}) },
    orderBy: { dispatchDate: 'asc' },
    take: 5000,
    select: {
      id: true,
      transferNumber: true,
      dispatchDate: true,
      toStepId: true,
      mo: { select: { moNumber: true, status: true } },
      toStep: { select: { name: true, contractor: { select: { id: true, code: true, name: true } } } },
      // Who the bundles were given to when sent; else, on an older transfer, the step's planned contractor.
      contractor: { select: { id: true, code: true, name: true } },
      lines: { select: { bundleId: true, dispatchedQty: true, receivedQty: true, shortQty: true, excessQty: true } },
      floorCards: { where: { kind: 'WORK' }, orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, createdAt: true, _count: { select: { entries: { where: { status: { in: ['POSTED', 'PENDING'] } } } } } } },
    },
  })
  const live = transfers.filter((t) => t.mo.status !== 'CLOSED' && t.mo.status !== 'DRAFT')
  const bundleIds = [...new Set(live.flatMap((t) => t.lines.map((l) => l.bundleId)))]
  const inHand = bundleIds.length
    ? await tx.wipEntry.groupBy({ by: ['bundleId', 'stepId'], where: { bundleId: { in: bundleIds }, bucket: 'WIP', vendorId: null }, _sum: { qty: true } })
    : []
  const hand = new Map(inHand.map((r) => [`${r.bundleId}|${r.stepId}`, r._sum.qty ?? 0]))
  const lastAt = bundleIds.length
    ? await tx.wipEntry.groupBy({ by: ['bundleId', 'stepId'], where: { bundleId: { in: bundleIds }, event: { reversedAt: null } }, _max: { createdAt: true } })
    : []
  const last = new Map(lastAt.map((r) => [`${r.bundleId}|${r.stepId}`, r._max.createdAt]))
  const out: Array<{
    id: string
    card: string
    mo: string
    stepId: string
    stage: string
    contractorId: string | null
    contractor: string
    sentOn: Date
    bundles: number
    pieces: number
    lastEntry: Date | null
    printed: string
    entered: boolean
  }> = []
  for (const t of live) {
    let bundles = 0
    let pieces = 0
    let lastEntry: Date | null = null
    for (const l of t.lines) {
      const k = `${l.bundleId}|${t.toStepId}`
      const n = Math.max(0, l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty) + Math.max(0, hand.get(k) ?? 0)
      if (n > 0) {
        bundles++
        pieces += n
      }
      const at = last.get(k)
      if (at && (!lastEntry || at > lastEntry)) lastEntry = at
    }
    if (!pieces) continue
    const card = t.floorCards[0]
    const given = t.contractor ?? t.toStep.contractor
    out.push({
      id: t.id,
      card: card ? cardCode(t.transferNumber, 'WORK', card.version) : t.transferNumber,
      mo: t.mo.moNumber,
      stepId: t.toStepId,
      stage: t.toStep.name,
      contractorId: given?.id ?? null,
      contractor: given ? `${given.code} ${given.name}` : 'No contractor named',
      sentOn: t.dispatchDate,
      bundles,
      pieces,
      lastEntry,
      printed: card ? (card.version > 1 ? `Duplicate ${card.version}` : 'Printed') : 'Not printed',
      entered: !!card && card._count.entries > 0,
    })
  }
  return out
}

/** P17: open cards by days, contractor and step, flagged after the set days. */
export const floorOpenCards: ReportDefinition = {
  id: 'floor-open-cards',
  module: 'production',
  title: 'Open Work Cards',
  description: 'Every work card whose bundles have not all moved on: by days open, contractor and stage, with those open longer than the set days flagged.',
  filters: [
    { key: 'stage', label: 'Stage', type: 'text', help: 'Part of a stage’s name.' },
    { key: 'contractor', label: 'Contractor', type: 'text', help: 'Part of a contractor’s name or code.' },
    { key: 'which', label: 'Show', type: 'select', options: [{ value: 'late', label: 'Only those open too long' }], emptyLabel: 'Every open card' },
  ],
  columns: [
    { key: 'late', label: 'Open', type: 'badge', width: 10, badges: { LATE: 'Too long', OK: 'In time' }, badgeTones: { LATE: 'warn', OK: 'good' } },
    { key: 'card', label: 'Card', type: 'text', width: 22 },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'stage', label: 'Stage', type: 'text', width: 18 },
    { key: 'contractor', label: 'Contractor', type: 'text', width: 24 },
    { key: 'sentOn', label: 'Sent On', type: 'date', width: 12 },
    { key: 'days', label: 'Days Open', type: 'qty', total: 'none' },
    { key: 'bundles', label: 'Bundles Out', type: 'integer', total: 'sum' },
    { key: 'pieces', label: 'Pieces Out', type: 'integer', total: 'sum' },
    { key: 'lastEntry', label: 'Last Entry', type: 'date', width: 12 },
    { key: 'printed', label: 'Card', type: 'text', width: 12 },
  ],
  pivot: { rows: ['contractor', 'stage'], values: ['pieces', 'bundles'], slicers: ['late'], note: 'Pieces still out with each contractor, stage by stage.' },

  async run({ tx, params, rowCap }) {
    const { openAlertDays } = await cardSettings()
    const now = Date.now()
    const stageQ = (params.stage ?? '').trim().toLowerCase()
    const conQ = (params.contractor ?? '').trim().toLowerCase()
    const rows = (await openCardRows(tx))
      .map((r) => {
        const days = Math.round(((now - r.sentOn.getTime()) / DAY) * 10) / 10
        return { ...r, days, late: days > openAlertDays ? 'LATE' : 'OK' }
      })
      .filter((r) => (!stageQ || r.stage.toLowerCase().includes(stageQ)) && (!conQ || r.contractor.toLowerCase().includes(conQ)) && (params.which !== 'late' || r.late === 'LATE'))
      .sort((a, b) => b.days - a.days)
    const late = rows.filter((r) => r.late === 'LATE')
    const pieces = rows.reduce((s, r) => s + r.pieces, 0)
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length
          ? `${rows.length} work ${rows.length === 1 ? 'card is' : 'cards are'} open with ${pieces.toLocaleString('en-IN')} pieces out; ${late.length} ${late.length === 1 ? 'has' : 'have'} been open more than ${openAlertDays} days.`
          : 'No work card is open: every bundle sent to an in-house stage has moved on.',
        kpis: [
          { label: 'Open cards', value: rows.length, format: 'integer', basis: 'bundles still on their way or in hand' },
          { label: `Open over ${openAlertDays} days`, value: late.length, format: 'integer', basis: 'Settings → Preferences → Paper cards' },
          { label: 'Pieces out', value: pieces, format: 'integer', basis: 'on open cards' },
        ],
        panels: [],
        insights: late.slice(0, 5).map((r) => `${r.card}: ${r.pieces} pieces with ${r.contractor} at ${r.stage}, open ${r.days} days.`),
        caveats: [
          'A card is open until every bundle on it has moved on from its stage (docs/16 §22). Pieces missing a part stay in hand and keep it open (P13).',
          'Only work on our premises: an outside unit’s work is on its job work order.',
        ],
      },
    }
  },
}

/** P23: the end-of-day list, contractor by contractor: sent, returned, still out, cards not entered. */
export const floorContractorDay: ReportDefinition = {
  id: 'floor-contractor-day',
  module: 'production',
  title: 'Contractor Day List',
  description: 'For one day, contractor by contractor: pieces sent to them, pieces back (done, damaged, short), what they still have, and their cards not yet entered.',
  filters: [
    { key: 'day', label: 'Day', type: 'date', help: 'Today when left blank.' },
    { key: 'contractor', label: 'Contractor', type: 'text', help: 'Part of a contractor’s name or code.' },
  ],
  columns: [
    { key: 'contractor', label: 'Contractor', type: 'text', width: 26 },
    { key: 'sent', label: 'Sent', type: 'integer', total: 'sum' },
    { key: 'done', label: 'Done', type: 'integer', total: 'sum' },
    { key: 'lost', label: 'Damaged or Short', type: 'integer', total: 'sum' },
    { key: 'out', label: 'Still Out', type: 'integer', total: 'sum' },
    { key: 'cards', label: 'Open Cards', type: 'integer', total: 'sum' },
    { key: 'notEntered', label: 'Cards Not Entered', type: 'integer', total: 'sum' },
  ],
  pivot: { rows: ['contractor'], values: ['sent', 'done', 'out'], note: 'The day, contractor by contractor.' },

  async run({ tx, params, rowCap }) {
    // The company's days (Settings → Company).
    const days = await floorDays(tx)
    const day = params.day || days.day(new Date())
    const from = days.start(day)
    const to = days.end(day)
    const steps = await tx.mOStep.findMany({ where: { contractorId: { not: null } }, select: { id: true, contractorId: true } })
    const stepContractor = new Map(steps.map((s) => [s.id, s.contractorId!]))
    const names = new Map((await tx.contractor.findMany({ select: { id: true, code: true, name: true } })).map((c) => [c.id, `${c.code} ${c.name}`]))
    type Row = { contractor: string; sent: number; done: number; lost: number; out: number; cards: number; notEntered: number }
    const rows = new Map<string, Row>()
    const at = (id: string | null) => {
      const k = id ?? ''
      let r = rows.get(k)
      if (!r) rows.set(k, (r = { contractor: id ? (names.get(id) ?? '—') : 'No contractor named', sent: 0, done: 0, lost: 0, out: 0, cards: 0, notEntered: 0 }))
      return r
    }
    // Sent to them that day: pieces put on the way to their stages.
    const sent = await tx.wipEntry.findMany({
      where: { eventType: 'DISPATCH', bucket: 'TRANSIT', qty: { gt: 0 }, vendorId: null, event: { reversedAt: null, eventDate: { gte: from, lte: to } } },
      select: { stepId: true, qty: true, event: { select: { transfer: { select: { contractorId: true } } } } },
    })
    for (const s of sent) at(s.event.transfer?.contractorId ?? stepContractor.get(s.stepId) ?? null).sent += s.qty
    // Back from them that day: work recorded at their stages, put down to whoever did it.
    const back = await tx.wipEntry.findMany({
      where: { eventType: 'PROCESS', qty: { gt: 0 }, vendorId: null, bucket: { in: ['DONE', 'DAMAGED', 'REJECTED', 'SHORT'] }, event: { reversedAt: null, eventDate: { gte: from, lte: to } } },
      select: { stepId: true, bucket: true, qty: true, event: { select: { contractorId: true } } },
    })
    for (const b of back) {
      const r = at(b.event.contractorId ?? stepContractor.get(b.stepId) ?? null)
      if (b.bucket === 'DONE') r.done += b.qty
      else r.lost += b.qty
    }
    // What they still have, and their cards: from the open cards, as they stand now.
    for (const c of await openCardRows(tx)) {
      const r = at(c.contractorId)
      r.out += c.pieces
      r.cards++
      if (!c.entered) r.notEntered++
    }
    const conQ = (params.contractor ?? '').trim().toLowerCase()
    const list = [...rows.values()]
      .filter((r) => r.sent + r.done + r.lost + r.out > 0 && (!conQ || r.contractor.toLowerCase().includes(conQ)))
      .sort((a, b) => b.out - a.out || a.contractor.localeCompare(b.contractor))
    const notEntered = list.reduce((s, r) => s + r.notEntered, 0)
    return {
      rows: list.slice(0, rowCap),
      totalRows: list.length > rowCap ? list.length : undefined,
      analysis: {
        headline: list.length
          ? `${day}: ${list.reduce((s, r) => s + r.sent, 0).toLocaleString('en-IN')} pieces sent to contractors, ${list.reduce((s, r) => s + r.done, 0).toLocaleString('en-IN')} done; ${list.reduce((s, r) => s + r.out, 0).toLocaleString('en-IN')} still out, on ${list.reduce((s, r) => s + r.cards, 0)} open cards, ${notEntered} of them not entered yet.`
          : `${day}: nothing sent to or back from a contractor, and nothing out.`,
        kpis: [
          { label: 'Sent', value: list.reduce((s, r) => s + r.sent, 0), format: 'integer', basis: day },
          { label: 'Done', value: list.reduce((s, r) => s + r.done, 0), format: 'integer', basis: day },
          { label: 'Still out', value: list.reduce((s, r) => s + r.out, 0), format: 'integer', basis: 'now' },
          { label: 'Cards not entered', value: notEntered, format: 'integer', basis: 'open cards with nothing entered from them' },
        ],
        panels: [],
        insights: [],
        caveats: [
          'Sent and back are by the work date: for a paper card, the date written on it (docs/16 §22).',
          'Still out and the cards are as they stand now, whatever the day chosen.',
        ],
      },
    }
  },
}
