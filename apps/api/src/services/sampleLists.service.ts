import { Prisma } from '@prisma/client'
import {
  closeOutSettled,
  colourOutcomes,
  floorStanding,
  handoverReady,
  jobOutstanding,
  qtyCells,
  type FloorStanding,
  type SampleCostSheet,
  type SampleNeed,
  type SampleSpecification,
} from '@ld-erp/shared'
import { requestPools } from './samplePool.service'
import { sampleNeeds } from './sampleSourcing.service'
import { handoverStanding } from './sampleHandover.service'

type Tx = Prisma.TransactionClient

/** A request found by its number, title, buyer's style, buyer or our style code. */
function requestSearch(q: string): Prisma.SampleRequestWhereInput {
  if (!q) return {}
  const like = { contains: q, mode: 'insensitive' as const }
  return {
    OR: [
      { number: like },
      { title: like },
      { buyerStyleRef: like },
      { customer: { name: like } },
      { style: { code: like } },
    ],
  }
}

/**
 * The lists behind Sampling's Materials tabs (11 Dec 2026): one list across
 * all samples each, read off the same pool the sample page reads, so a tab
 * never says something different from the sample it opens.
 */

/**
 * Material Needs: every bought line of a released round of an open request
 * that is still to buy, on order, or to issue (its pool cover has something
 * remaining). Lines issued in full, waived, or of an earlier round are left out.
 */
export async function materialNeeds(tx: Tx, q = ''): Promise<SampleNeed[]> {
  const needs = await sampleNeeds(tx, { q, includeDone: true })
  return needs.filter((n) => (n.cover?.remaining ?? 0) > 0)
}

/** One item a request holds in one sample store. */
export interface SampleHolding {
  requestId: string
  number: string
  title: string
  buyer: string | null
  cancelled: boolean
  /** Latest round's state, as the register shows it. */
  state: string
  /** Leftover: the request no longer needs it (closeOutSettled), so it is closed out. */
  settled: boolean
  item: { id: string; code: string; name: string; uom: string | null }
  store: { id: string; name: string }
  received: number
  issued: number
  closed: number
  /** What the request still holds there. */
  available: number
}

/**
 * Sample Store: what each request holds in the sample stores, item by store
 * (only what it still holds). With `leftovers`, only requests that no longer
 * need it — cancelled, decided by the buyer, or handed over — whose material
 * waits to be closed out. Cancelled requests stay here: their leftovers do.
 */
export async function sampleHoldings(tx: Tx, f: { q?: string; leftovers?: boolean } = {}): Promise<SampleHolding[]> {
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      // Only a released round can have bought or issued anything.
      rounds: { some: { releasedAt: { not: null } } },
      ...requestSearch(f.q?.trim() ?? ''),
    },
    select: {
      id: true,
      number: true,
      title: true,
      cancelledAt: true,
      customer: { select: { name: true } },
      rounds: { orderBy: { revision: 'desc' }, select: { state: true, handover: true } },
    },
    orderBy: { number: 'asc' },
  })
  if (!requests.length) return []
  const pools = await requestPools(tx, requests.map((r) => r.id))
  const held = requests.flatMap((r) =>
    (pools.get(r.id)?.stores ?? []).filter((s) => s.available > 0).map((s) => ({ r, s }))
  )
  const [items, stores] = await Promise.all([
    tx.item.findMany({
      where: { id: { in: [...new Set(held.map((h) => h.s.itemId))] } },
      select: { id: true, code: true, name: true, uom: { select: { symbol: true } } },
    }),
    tx.warehouse.findMany({
      where: { id: { in: [...new Set(held.map((h) => h.s.warehouseId))] } },
      select: { id: true, name: true },
    }),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const storeOf = new Map(stores.map((w) => [w.id, w]))
  return held
    .map(({ r, s }): SampleHolding => {
      const item = itemOf.get(s.itemId)
      return {
        requestId: r.id,
        number: r.number,
        title: r.title,
        buyer: r.customer?.name ?? null,
        cancelled: !!r.cancelledAt,
        state: r.cancelledAt ? 'CANCELLED' : r.rounds[0]?.state ?? 'DRAFT',
        settled: closeOutSettled(r),
        item: { id: s.itemId, code: item?.code ?? '', name: item?.name ?? s.itemId, uom: item?.uom?.symbol ?? null },
        store: { id: s.warehouseId, name: storeOf.get(s.warehouseId)?.name ?? s.warehouseId },
        received: s.received,
        issued: s.issued,
        closed: s.closed,
        available: s.available,
      }
    })
    .filter((h) => !f.leftovers || h.settled)
}

/** A round on the floor: its request, and where it stands (floorStanding, as the sample page reads it). */
export interface FloorRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  requiredAt: Date | null
  revision: number
  state: string
  standing: FloorStanding
}

/**
 * On the Floor: the latest round of every open request that is released and
 * not through QC yet (being made, or failed QC). With `qc`, QC Due: those
 * whose making is complete, and failed rounds to inspect again.
 */
export async function floorRounds(tx: Tx, f: { q?: string; qc?: boolean } = {}): Promise<FloorRow[]> {
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      cancelledAt: null,
      // The request carries its latest round's state (sampling.service event()).
      state: { in: ['RELEASED', 'QC_FAILED'] },
      ...requestSearch(f.q?.trim() ?? ''),
    },
    select: {
      id: true,
      number: true,
      title: true,
      requiredAt: true,
      customer: { select: { name: true } },
      rounds: {
        orderBy: { revision: 'desc' },
        take: 1,
        select: {
          revision: true,
          state: true,
          specification: true,
          stages: {
            orderBy: { sequence: 'asc' },
            select: {
              id: true,
              sequence: true,
              name: true,
              execution: true,
              departmentId: true,
              wholeStep: true,
              doneQty: true,
              rejectedQty: true,
              completedAt: true,
            },
          },
          works: { select: { id: true, stageId: true, cells: true, undoneAt: true } },
          transfers: {
            select: { id: true, fromStageId: true, toStageId: true, cells: true, receivedCells: true, undoneAt: true },
          },
          jobWorks: {
            select: {
              id: true,
              stageId: true,
              cells: true,
              cancelledAt: true,
              vendor: { select: { name: true } },
              returns: { select: { id: true, cells: true, undoneAt: true } },
            },
          },
          materials: { select: { plannedQty: true, issuedQty: true, returnedQty: true, waivedAt: true } },
        },
      },
    },
    orderBy: { number: 'asc' },
  })
  return requests
    .filter((r) => r.rounds[0])
    .map((r): FloorRow => {
      const round = r.rounds[0]
      return {
        requestId: r.id,
        number: r.number,
        title: r.title,
        buyer: r.customer?.name ?? null,
        requiredAt: r.requiredAt,
        revision: round.revision,
        state: round.state,
        standing: floorStanding({
          ...round,
          specification: round.specification as unknown as Pick<SampleSpecification, 'colours'>,
        }),
      }
    })
    .filter((r) => !f.qc || r.state === 'QC_FAILED' || (r.state === 'RELEASED' && r.standing.complete))
}

/** One sample job-work challan (the JW series), with what is still out on it. */
export interface JobWorkRow {
  id: string
  number: string
  sentOn: Date
  expectedBack: Date | null
  unit: string
  stage: string
  requestId: string
  requestNumber: string
  title: string
  buyer: string | null
  revision: number
  requestCancelled: boolean
  sent: number
  back: number
  out: number
  /** Cancelled; open while pieces are still out; closed once all are back. */
  status: 'OPEN' | 'CLOSED' | 'CANCELLED'
}

/**
 * Job Work Challans: every sample challan to an outside unit, newest first,
 * found by its own number or its request's. Cancelled requests' challans stay:
 * they are records.
 */
export async function jobWorkList(tx: Tx, q = ''): Promise<JobWorkRow[]> {
  const term = q.trim()
  const jobs = await tx.sampleJobWork.findMany({
    where: {
      round: { request: { deletedAt: null } },
      ...(term
        ? {
            OR: [
              { number: { contains: term, mode: 'insensitive' as const } },
              { vendor: { name: { contains: term, mode: 'insensitive' as const } } },
              { round: { request: requestSearch(term) } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      number: true,
      sentOn: true,
      expectedBack: true,
      cancelledAt: true,
      cells: true,
      vendor: { select: { name: true } },
      stage: { select: { name: true } },
      returns: { select: { id: true, cells: true, undoneAt: true } },
      round: {
        select: {
          revision: true,
          request: { select: { id: true, number: true, title: true, cancelledAt: true, customer: { select: { name: true } } } },
        },
      },
    },
    orderBy: [{ sentOn: 'desc' }, { number: 'desc' }],
  })
  return jobs.map((j): JobWorkRow => {
    const cells = jobOutstanding(j)
    const sum = (k: 'sent' | 'back' | 'out') => cells.reduce((t, c) => t + c[k], 0)
    const out = sum('out')
    return {
      id: j.id,
      number: j.number,
      sentOn: j.sentOn,
      expectedBack: j.expectedBack,
      unit: j.vendor.name,
      stage: j.stage.name,
      requestId: j.round.request.id,
      requestNumber: j.round.request.number,
      title: j.round.request.title,
      buyer: j.round.request.customer?.name ?? null,
      revision: j.round.revision,
      requestCancelled: !!j.round.request.cancelledAt,
      sent: sum('sent'),
      back: sum('back'),
      out,
      status: j.cancelledAt ? 'CANCELLED' : out > 0 ? 'OPEN' : 'CLOSED',
    }
  })
}

// ── Buyer & Handover tabs ─────────────────────────────────────────────────────

/** What colourOutcomes and handoverReady read of a round, as the sample page loads it. */
const reviewRound = {
  revision: true,
  state: true,
  specification: true,
  qc: true,
  submission: true,
  decision: true,
  handover: true,
  dispatches: { select: { cells: true, cancelledAt: true } },
  stages: {
    orderBy: { sequence: 'asc' as const },
    select: {
      id: true,
      sequence: true,
      name: true,
      execution: true,
      departmentId: true,
      wholeStep: true,
      doneQty: true,
      rejectedQty: true,
      completedAt: true,
    },
  },
  works: { select: { id: true, stageId: true, cells: true, undoneAt: true } },
  transfers: {
    select: { id: true, fromStageId: true, toStageId: true, cells: true, receivedCells: true, undoneAt: true },
  },
  jobWorks: {
    select: { id: true, stageId: true, cells: true, cancelledAt: true, returns: { select: { id: true, cells: true, undoneAt: true } } },
  },
} satisfies Prisma.SampleRoundSelect
type ReviewRow = Prisma.SampleRoundGetPayload<{ select: typeof reviewRound }>
/** A round as the shared review rules read it. */
const asReview = (r: ReviewRow) => ({
  ...r,
  specification: r.specification as unknown as Pick<SampleSpecification, 'colours' | 'measurements'>,
})

/** One sample delivery challan (the SDC series). */
export interface DispatchRow {
  id: string
  number: string
  sentOn: Date
  recipient: string
  mode: string
  courier: string | null
  awb: string | null
  requestId: string
  requestNumber: string
  title: string
  buyer: string | null
  revision: number
  colours: string[]
  pieces: number
  cancelled: boolean
  requestCancelled: boolean
}

/**
 * Delivery Challans: every challan that sent samples to the buyer, newest
 * first, found by its own number, courier or airway bill, or its request's.
 * Cancelled challans and cancelled requests' challans stay: they are records.
 */
export async function dispatchList(tx: Tx, q = ''): Promise<DispatchRow[]> {
  const term = q.trim()
  const like = { contains: term, mode: 'insensitive' as const }
  const rows = await tx.sampleDispatch.findMany({
    where: {
      round: { request: { deletedAt: null } },
      ...(term
        ? {
            OR: [
              { number: like },
              { courier: like },
              { awb: like },
              { recipient: like },
              { round: { request: requestSearch(term) } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      number: true,
      sentOn: true,
      recipient: true,
      mode: true,
      courier: true,
      awb: true,
      cells: true,
      cancelledAt: true,
      round: {
        select: {
          revision: true,
          request: { select: { id: true, number: true, title: true, cancelledAt: true, customer: { select: { name: true } } } },
        },
      },
    },
    orderBy: [{ sentOn: 'desc' }, { number: 'desc' }],
  })
  return rows.map((d): DispatchRow => {
    const cells = qtyCells(d.cells)
    return {
      id: d.id,
      number: d.number,
      sentOn: d.sentOn,
      recipient: d.recipient,
      mode: d.mode,
      courier: d.courier,
      awb: d.awb,
      requestId: d.round.request.id,
      requestNumber: d.round.request.number,
      title: d.round.request.title,
      buyer: d.round.request.customer?.name ?? null,
      revision: d.round.revision,
      colours: [...new Set(cells.map((c) => c.colour))],
      pieces: cells.reduce((t, c) => t + c.qty, 0),
      cancelled: !!d.cancelledAt,
      requestCancelled: !!d.round.request.cancelledAt,
    }
  })
}

/** One colour of one round, sent to the buyer or decided. */
export interface DecisionRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  revision: number
  colour: string
  sentPieces: number
  /** The buyer's word (APPROVED, CHANGES_REQUIRED, REJECTED), DROPPED by us, or AWAITING. */
  status: string
  decidedAt: string | Date | null
  buyerName: string | null
  conditions: string | null
}

/**
 * Buyer Decisions: every colour of every round that went to the buyer or was
 * decided, by colourOutcomes as the sample page reads it. Awaiting first, then
 * the newest decisions. Open requests only.
 */
export async function decisionList(tx: Tx, q = ''): Promise<DecisionRow[]> {
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      cancelledAt: null,
      rounds: { some: { OR: [{ dispatches: { some: {} } }, { submission: { not: Prisma.AnyNull } }, { decision: { not: Prisma.AnyNull } }] } },
      ...requestSearch(q.trim()),
    },
    select: {
      id: true,
      number: true,
      title: true,
      customer: { select: { name: true } },
      rounds: { orderBy: { revision: 'desc' }, select: reviewRound },
    },
    orderBy: { number: 'asc' },
  })
  const rows = requests.flatMap((r) =>
    r.rounds.flatMap((round) =>
      colourOutcomes(asReview(round))
        .filter((o) => o.sent.length > 0 || o.decision)
        .map(
          (o): DecisionRow => ({
            requestId: r.id,
            number: r.number,
            title: r.title,
            buyer: r.customer?.name ?? null,
            revision: round.revision,
            colour: o.colour,
            sentPieces: o.sent.reduce((t, c) => t + c.qty, 0),
            status: o.decision?.result ?? 'AWAITING',
            decidedAt: o.decision?.at ?? null,
            buyerName: o.decision?.buyerName || null,
            conditions: o.decision?.conditions || null,
          })
        )
    )
  )
  const when = (d: DecisionRow) => (d.decidedAt ? new Date(d.decidedAt).getTime() : 0)
  return rows.sort((a, b) =>
    a.status === 'AWAITING' && b.status !== 'AWAITING'
      ? -1
      : b.status === 'AWAITING' && a.status !== 'AWAITING'
        ? 1
        : when(b) - when(a)
  )
}

/** A request ready to hand over, or with its handover prepared or accepted. */
export interface HandoverRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  /** The colours approved, which a handover BOM may be for. */
  approved: string[]
  handover: ReturnType<typeof handoverStanding>
  status: 'TO_PREPARE' | 'PREPARED' | 'ACCEPTED'
}

/**
 * Handover: requests ready by the page's own rule (handoverReady: every colour
 * ended and one approved, in whichever round), or already handed over. Open
 * requests only; narrowed in the database to those with an approved round or
 * a handover, then the rule decides.
 */
export async function handoverList(tx: Tx, q = ''): Promise<HandoverRow[]> {
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      cancelledAt: null,
      rounds: { some: { OR: [{ state: 'APPROVED' }, { handover: { not: Prisma.AnyNull } }] } },
      ...requestSearch(q.trim()),
    },
    select: {
      id: true,
      number: true,
      title: true,
      customer: { select: { name: true } },
      rounds: { orderBy: { revision: 'desc' }, select: reviewRound },
    },
    orderBy: { number: 'asc' },
  })
  return requests.flatMap((r): HandoverRow[] => {
    const ready = handoverReady(r.rounds.map(asReview))
    const handover = handoverStanding(r.rounds.find((x) => x.handover)?.handover ?? null)
    if (!ready.ready && !handover) return []
    return [
      {
        requestId: r.id,
        number: r.number,
        title: r.title,
        buyer: r.customer?.name ?? null,
        approved: ready.approved,
        handover,
        status: handover?.acceptedAt ? 'ACCEPTED' : handover ? 'PREPARED' : 'TO_PREPARE',
      },
    ]
  })
}

/** A request's cost sheet: provisional, or the figures it was finalised at. */
export interface CostSheetRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  state: string
  cancelled: boolean
  finalised: {
    at: Date
    by: string | null
    material: number
    labour: number
    misc: number
    total: number
    pieces: number
    perPiece: number | null
  } | null
}

/**
 * Cost Sheets: every request past its first release, finalised ones with the
 * figures they stand at, the rest provisional (worked out on the sample page).
 * Cancelled requests stay: their costs are still finalised as they stopped.
 * For those who see costs only; the route checks that.
 */
export async function costSheetList(tx: Tx, q = ''): Promise<CostSheetRow[]> {
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      rounds: { some: { releasedAt: { not: null } } },
      ...requestSearch(q.trim()),
    },
    select: {
      id: true,
      number: true,
      title: true,
      state: true,
      cancelledAt: true,
      costSheet: true,
      costFinalisedAt: true,
      costFinalisedBy: true,
      customer: { select: { name: true } },
    },
    orderBy: { number: 'desc' },
  })
  return requests.map((r): CostSheetRow => {
    const s = r.costFinalisedAt ? (r.costSheet as unknown as SampleCostSheet | null) : null
    return {
      requestId: r.id,
      number: r.number,
      title: r.title,
      buyer: r.customer?.name ?? null,
      state: r.cancelledAt ? 'CANCELLED' : r.state,
      cancelled: !!r.cancelledAt,
      finalised:
        r.costFinalisedAt && s
          ? {
              at: r.costFinalisedAt,
              by: r.costFinalisedBy,
              material: s.material,
              labour: s.labour,
              misc: s.misc,
              total: s.total,
              pieces: s.pieces,
              perPiece: s.perPiece,
            }
          : null,
    }
  })
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

/** Today's start in India, whatever the server's own clock zone. */
function istToday(now: Date) {
  const ymd = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)
  return new Date(`${ymd}T00:00:00+05:30`)
}
/**
 * Open requests (not cancelled, not handed over) past their required date,
 * or due in the next seven days, by the day in India. The register's
 * ?due= filter and the dashboard's figures read this one rule.
 */
export function dueWhere(due: 'late' | 'week', now = new Date()): Prisma.SampleRequestWhereInput {
  const start = istToday(now)
  const weekEnd = new Date(start.getTime() + 7 * 86_400_000)
  return {
    cancelledAt: null,
    rounds: { none: { handover: { not: Prisma.AnyNull } } },
    requiredAt: due === 'late' ? { lt: start } : { gte: start, lt: weekEnd },
  }
}

/** The Sampling dashboard's figures, each counted by the list it opens. */
export async function sampleDashboard(tx: Tx, now = new Date()) {
  const [late, dueThisWeek, floor, qcDue, handovers, needs, leftovers] = await Promise.all([
    tx.sampleRequest.count({ where: { deletedAt: null, ...dueWhere('late', now) } }),
    tx.sampleRequest.count({ where: { deletedAt: null, ...dueWhere('week', now) } }),
    floorRounds(tx, {}),
    floorRounds(tx, { qc: true }),
    handoverList(tx, ''),
    materialNeeds(tx, ''),
    sampleHoldings(tx, { leftovers: true }),
  ])
  // Open requests: one accepted into production is finished, so it is not counted.
  const finished = handovers.filter((h) => h.status === 'ACCEPTED').map((h) => h.requestId)
  const byState = await tx.sampleRequest.groupBy({
    by: ['state'],
    where: { deletedAt: null, cancelledAt: null, id: { notIn: finished } },
    _count: { _all: true },
  })
  const count = (...states: string[]) =>
    byState.filter((s) => states.includes(s.state)).reduce((t, s) => t + s._count._all, 0)
  return {
    late,
    dueThisWeek,
    draft: count('DRAFT'),
    onFloor: floor.length,
    qcDue: qcDue.length,
    withBuyer: count('QC_PASSED', 'SUBMITTED'),
    toHandOver: handovers.filter((h) => h.status !== 'ACCEPTED').length,
    toBuy: needs.filter((n) => (n.cover?.toBuy ?? 0) > 0).length,
    leftovers: leftovers.length,
    /** Open requests by where their latest round stands, for the one chart. */
    stages: [
      { key: 'draft', label: 'Draft', count: count('DRAFT') },
      { key: 'making', label: 'Being made', count: count('RELEASED', 'QC_FAILED') },
      { key: 'buyer', label: 'With buyer', count: count('QC_PASSED', 'SUBMITTED') },
      { key: 'changes', label: 'Changes asked', count: count('CHANGES_REQUIRED') },
      { key: 'approved', label: 'Approved', count: count('APPROVED') },
      { key: 'rejected', label: 'Rejected', count: count('REJECTED') },
    ],
  }
}
