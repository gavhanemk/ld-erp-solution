import type { Prisma, PrismaClient } from '@prisma/client'

/**
 * A manufacturing order's history: who changed what on it, and when, in plain
 * words, read from the audit trail. Every save of an order keeps the whole of
 * it as it was and as it became; here the two are compared, so "Edited"
 * says what: a date moved, a size's pieces changed, a line added, the routing
 * swapped. Raising, releasing, holds, stages, closing and completing are told
 * as such.
 */

type Db = PrismaClient | Prisma.TransactionClient
// A saved snapshot: the order as the audit row kept it (JSON), or as Prisma returned it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Snap = Record<string, any>

const asObj = (v: unknown): Snap | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Snap) : null)
const isOrder = (s: Snap | null): s is Snap => !!s && typeof s.moNumber === 'string'

const day = (v: unknown) => {
  if (!v) return '—'
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}
const sameDay = (a: unknown, b: unknown) => day(a) === day(b)
const pcs = (n: unknown) => `${Number(n ?? 0).toLocaleString('en-IN')} pcs`
const word = (s: unknown) => String(s ?? '').toLowerCase().replace(/_/g, ' ')

const lineName = (l: Snap) => `${l?.style?.code ?? 'Style'}${l?.color ? ` ${l.color}` : ''}`
const lineKey = (l: Snap) => `${l?.style?.code ?? ''}|${l?.color ?? ''}`
const sizesOf = (l: Snap) =>
  new Map<string, { qty: number; seq: number }>(
    ((l?.sizes ?? []) as Snap[]).map((s) => [String(s?.size?.code ?? '—'), { qty: Number(s?.qty ?? 0), seq: Number(s?.size?.sequence ?? 0) }]),
  )
const sizeList = (l: Snap) =>
  [...sizesOf(l).entries()]
    .sort((a, b) => a[1].seq - b[1].seq)
    .map(([code, v]) => `${code} × ${v.qty}`)
    .join(', ')

/** What changed between two snapshots of one order, in plain words; empty when nothing did. */
export function moChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  // Our tags follow the order's brand (garment.service applyTagRule): switched by the edit, it says so.
  if (typeof before.tagGarments === 'boolean' && typeof after.tagGarments === 'boolean' && before.tagGarments !== after.tagGarments) {
    out.push(after.tagGarments ? 'Garment tags switched on (now our own brand)' : "Garment tags switched off (now a customer's brand or job work)")
  }
  if (!sameDay(before.plannedStartDate, after.plannedStartDate)) out.push(`Planned start: ${day(before.plannedStartDate)} → ${day(after.plannedStartDate)}`)
  if (!sameDay(before.plannedEndDate, after.plannedEndDate)) out.push(`Planned finish: ${day(before.plannedEndDate)} → ${day(after.plannedEndDate)}`)
  const nb = String(before.notes ?? '').trim()
  const na = String(after.notes ?? '').trim()
  if (nb !== na) out.push(!nb ? `Notes added: “${na}”` : !na ? `Notes cleared (they said “${nb}”)` : `Notes: “${nb}” → “${na}”`)
  const rb = before.routing?.code ?? null
  const ra = after.routing?.code ?? null
  if (rb !== ra) out.push(!ra ? `Routing ${rb} taken off` : !rb ? `Routing set: ${ra}` : `Routing: ${rb} → ${ra}`)

  // Lines, by style and colour: a save writes them afresh, so their own ids change.
  const was = new Map<string, Snap>(((before.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  const now = new Map<string, Snap>(((after.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  for (const [k, l] of now) {
    const old = was.get(k)
    if (!old) {
      out.push(`${lineName(l)} added: ${sizeList(l) || pcs(l.totalQty)}`)
      continue
    }
    const sb = sizesOf(old)
    const sa = sizesOf(l)
    const codes = [...new Set([...sb.keys(), ...sa.keys()])].sort(
      (x, y) => (sa.get(x)?.seq ?? sb.get(x)?.seq ?? 0) - (sa.get(y)?.seq ?? sb.get(y)?.seq ?? 0),
    )
    for (const code of codes) {
      const q0 = sb.get(code)?.qty ?? 0
      const q1 = sa.get(code)?.qty ?? 0
      if (q0 !== q1) out.push(`${lineName(l)} · size ${code}: ${q0} → ${q1} pcs`)
    }
    if (!sb.size && !sa.size && Number(old.totalQty) !== Number(l.totalQty)) out.push(`${lineName(l)}: ${pcs(old.totalQty)} → ${pcs(l.totalQty)}`)
    const vb = old.bom?.version ?? null
    const va = l.bom?.version ?? null
    if (vb !== va) out.push(`${lineName(l)} · BOM ${vb ? `v${vb}` : 'none'} → ${va ? `v${va}` : 'none'}`)
  }
  for (const [k, l] of was) if (!now.has(k)) out.push(`${lineName(l)} removed (it was ${pcs(l.totalQty)})`)
  if (Number(before.totalPlannedQty) !== Number(after.totalPlannedQty)) {
    out.push(`Total: ${pcs(before.totalPlannedQty)} → ${pcs(after.totalPlannedQty)}`)
  }
  return out
}

/** One save, in a few words: what happened, and the details under it. */
function describe(action: string, beforeRaw: unknown, afterRaw: unknown): { what: string; changes: string[] } {
  const b = asObj(beforeRaw)
  const a = asObj(afterRaw)

  if (action === 'CREATE' && isOrder(a)) {
    const changes = ((a.lines ?? []) as Snap[]).map((l) => `${lineName(l)}: ${sizeList(l) || pcs(l.totalQty)}`)
    changes.push(`Total ${pcs(a.totalPlannedQty)}`)
    if (a.plannedStartDate || a.plannedEndDate) changes.push(`Planned ${day(a.plannedStartDate)} → ${day(a.plannedEndDate)}`)
    if (a.routing?.code) changes.push(`Routing ${a.routing.code}`)
    if (a.notes) changes.push(`Notes: “${a.notes}”`)
    return { what: a.status === 'DRAFT' ? 'Raised as a draft' : 'Raised and released to the floor', changes }
  }
  if (isOrder(b) && isOrder(a)) {
    if (b.status !== a.status) {
      if (a.status === 'CLOSED') return { what: 'Closed', changes: a.closeReason ? [a.closeReason] : [] }
      if (a.status === 'COMPLETED') {
        return { what: `Completed with ${pcs(a.totalPackedQty)} of ${pcs(a.totalPlannedQty)}`, changes: a.closeReason ? [a.closeReason] : [] }
      }
      return { what: `Status: ${word(b.status)} → ${word(a.status)}`, changes: [] }
    }
    const changes = moChanges(b, a)
    return { what: 'Edited', changes: changes.length ? changes : ['Saved, nothing changed'] }
  }
  if (!b && isOrder(a)) return { what: a.status === 'RELEASED' ? 'Released to the floor' : 'Updated', changes: [] }
  if (a && 'heldAt' in a) {
    return a.heldAt
      ? { what: 'Put on hold', changes: a.holdReason ? [String(a.holdReason)] : [] }
      : { what: 'Taken off hold', changes: a.resumedBecause ? [String(a.resumedBecause)] : [] }
  }
  if (a && 'tagGarments' in a) return { what: a.tagGarments ? 'Garment tags switched on' : 'Garment tags switched off', changes: [] }
  // A size jump at stitching, and its undo.
  if (a && ('sizeChange' in a || 'sizeChangeUndone' in a)) {
    const undone = 'sizeChangeUndone' in a
    const c = asObj(undone ? a.sizeChangeUndone : a.sizeChange) ?? {}
    const short = (code: unknown) => String(code).split('-').pop()
    const moves = ((c.moves ?? []) as Snap[]).map((m) =>
      // Inside its own bundle since 12 Nov 2026 ("in B006"); into a new bundle before ("B006 → B042").
      m.from === m.to
        ? undone
          ? `${pcs(m.qty)} back to ${m.fromSize} (in ${short(m.from)})`
          : `${pcs(m.qty)} ${m.fromSize} → ${m.toSize} (in ${short(m.from)})`
        : undone
          ? `${pcs(m.qty)} back to ${m.fromSize} (${short(m.to)} → ${short(m.from)})`
          : `${pcs(m.qty)} ${m.fromSize} → ${m.toSize} (${short(m.from)} → ${short(m.to)})`,
    )
    return { what: `${undone ? 'Size change undone' : 'Sizes changed'}${c.step ? ` at ${c.step}` : ''}`, changes: [...moves, ...(c.reason ? [String(c.reason)] : [])] }
  }
  if (a && Array.isArray(a.route)) {
    const route = (a.route as string[]).join(' → ') || 'none'
    if (b && Array.isArray(b.route)) {
      return { what: 'Stages changed', changes: [`${(b.route as string[]).join(' → ') || 'none'} → ${route}`, ...(a.reason ? [String(a.reason)] : [])] }
    }
    return { what: `Stages set up${a.routing ? ` from ${a.routing}` : ''}`, changes: [route] }
  }
  return { what: action === 'CREATE' ? 'Created' : 'Updated', changes: [] }
}

/** The order's history, newest first. */
export async function moHistory(db: Db, moId: string) {
  const logs = await db.auditLog.findMany({
    where: { entityType: 'ManufacturingOrder', entityId: moId },
    select: { id: true, action: true, before: true, after: true, createdAt: true, user: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  return logs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, ...describe(l.action, l.before, l.after) }))
}

const soWord = (status: unknown) =>
  status === 'CANCELLED'
    ? 'Cancelled'
    : status === 'COMPLETED'
      ? 'Completed'
      : status === 'PARTIALLY_DISPATCHED'
        ? 'Partly dispatched'
        : status === 'IN_PRODUCTION'
          ? 'Moved to production'
          : status === 'CONFIRMED'
            ? 'Confirmed'
            : 'Saved as a draft'

/** One save of the sales order this MO was made for, in a few words — a coarser, status-level story than the order's own (see describe above): the journey only needs to say it was confirmed or amended, not list every field that moved. */
function describeSO(action: string, beforeRaw: unknown, afterRaw: unknown): { what: string; changes: string[] } {
  const b = asObj(beforeRaw)
  const a = asObj(afterRaw)
  if (action === 'CREATE' && a) return { what: soWord(a.status), changes: [] }
  if (action === 'APPROVE') return { what: 'Confirmed', changes: [] }
  if (b && a && b.status !== a.status) return { what: soWord(a.status), changes: a.cancelReason ? [String(a.cancelReason)] : a.shortCloseReason ? [String(a.shortCloseReason)] : [] }
  if (b && a) return { what: 'Amended', changes: a.amendReason ? [String(a.amendReason)] : [] }
  return { what: 'Updated', changes: [] }
}

/** One save of the quotation this order's sales order was won from, just as coarsely. */
function describeQT(action: string, beforeRaw: unknown, afterRaw: unknown): { what: string; changes: string[] } {
  const b = asObj(beforeRaw)
  const a = asObj(afterRaw)
  if (action === 'CREATE') return { what: 'Raised', changes: [] }
  if (b && a && b.status !== a.status) {
    const s = String(a.status)
    return {
      what: s === 'SENT' ? 'Sent to the buyer' : s === 'WON' ? 'Won — a sales order made from it' : s === 'LOST' ? 'Lost' : s,
      changes: a.lostReason ? [String(a.lostReason)] : [],
    }
  }
  return { what: 'Updated', changes: [] }
}

/** One save of a material requisition raised for this order: raised, approved or turned down, issued, closed. */
function describeMR(action: string, beforeRaw: unknown, afterRaw: unknown): { what: string; changes: string[] } {
  const b = asObj(beforeRaw)
  const a = asObj(afterRaw)
  if (action === 'CREATE') return { what: 'Raised', changes: [] }
  if (b && a && b.status !== a.status) {
    return { what: a.status === 'REJECTED' ? 'Turned down' : 'Approved', changes: a.rejectionReason ? [String(a.rejectionReason)] : [] }
  }
  if (b && a && !b.issuedAt && a.issuedAt) return { what: 'Issued by the store', changes: [] }
  if (b && a && !b.closedAt && a.closedAt) return { what: 'Closed', changes: a.closeReason ? [String(a.closeReason)] : [] }
  return { what: 'Updated', changes: [] }
}

/**
 * The whole order's journey: the quotation it may have started as, the sales
 * order it was won on, every material requisition raised for it, and this
 * manufacturing order itself — one list, oldest first, read the way the
 * order actually happened rather than as this screen's own recent activity
 * (17 Dec 2026, the owner: "the travel of that order from Quotation, SO, MO
 * till production completion" — and "mention all steps material requisition
 * happened and approved", missing because a requisition keeps its own audit
 * trail under itself, never under the order it was raised for). Coarser the
 * further back it goes: the quotation, sales order and requisitions say only
 * what changed in status, since that level of field-by-field diffing belongs
 * to their own screens, not to a summary of a different document.
 */
export async function orderJourney(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({ where: { id: moId }, select: { soId: true } })
  const so = mo?.soId ? await db.salesOrder.findUnique({ where: { id: mo.soId }, select: { id: true, soNumber: true, quotationId: true } }) : null
  const qt = so?.quotationId ? await db.salesQuotation.findUnique({ where: { id: so.quotationId }, select: { id: true, quoteNumber: true } }) : null
  const mrs = await db.materialRequisition.findMany({ where: { moId }, select: { id: true, mrNumber: true } })

  const logsOf = (entityType: string, entityId: string) =>
    db.auditLog.findMany({
      where: { entityType, entityId },
      select: { id: true, action: true, before: true, after: true, createdAt: true, user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    })

  const [qtLogs, soLogs, moLogs, mrLogs] = await Promise.all([
    qt ? logsOf('SalesQuotation', qt.id) : Promise.resolve([]),
    so ? logsOf('SalesOrder', so.id) : Promise.resolve([]),
    logsOf('ManufacturingOrder', moId),
    Promise.all(mrs.map((mr) => logsOf('MaterialRequisition', mr.id).then((logs) => logs.map((l) => ({ ...l, mrNumber: mr.mrNumber }))))),
  ])

  const entries = [
    ...qtLogs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, docs: [qt!.quoteNumber], docKind: 'Quotation' as const, ...describeQT(l.action, l.before, l.after) })),
    ...soLogs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, docs: [so!.soNumber], docKind: 'Sales order' as const, ...describeSO(l.action, l.before, l.after) })),
    ...mrLogs.flat().map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, docs: [l.mrNumber], docKind: 'Material requisition' as const, ...describeMR(l.action, l.before, l.after) })),
    ...moLogs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, docs: [] as string[], docKind: 'Manufacturing order' as const, ...describe(l.action, l.before, l.after) }))
      // A save that changed nothing (a form re-submitted as it stood) says so
      // only to the screen that saved it, never to this history: a timeline
      // entry with nothing under it reads as a gap, not an event.
      .filter((e) => !(e.what === 'Edited' && e.changes.length === 1 && e.changes[0] === 'Saved, nothing changed')),
  ]
  entries.sort((a, b) => a.at.getTime() - b.at.getTime())

  // One action can touch this order more than once at a stroke — "Raise requisitions" makes
  // one per process in a single go, the bulk Approve dialog runs through a tick-list the same
  // way, and moving several colours onto a style's current BOM writes one audit row per line.
  // Each still writes its own row a few milliseconds apart; told one by one that reads as many
  // separate events when it was one action, so adjacent rows of the same kind, the same thing
  // having happened, by the same person, within a few seconds of each other, join into one
  // entry — every requisition it covered listed together, or every change it made listed under
  // the one headline, rather than the same headline repeated down the page.
  const BURST_MS = 15_000
  const merged: typeof entries = []
  for (const e of entries) {
    const last = merged[merged.length - 1]
    const sameBurst = last && last.docKind === e.docKind && last.what === e.what && last.by === e.by && e.at.getTime() - last.at.getTime() <= BURST_MS
    if (sameBurst) {
      last.docs.push(...e.docs)
      last.changes.push(...e.changes)
    } else merged.push({ ...e, docs: [...e.docs], changes: [...e.changes] })
  }
  // A burst on a document that is always the same one (an SO, say, saved twice inside the
  // window) names it once, not twice; a burst of several requisitions keeps each of them.
  for (const e of merged) e.docs = [...new Set(e.docs)].sort()
  return merged
}
