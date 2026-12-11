import type { Prisma } from '@prisma/client'
import {
  closeOutSettled,
  floorStanding,
  jobOutstanding,
  type FloorStanding,
  type SampleNeed,
  type SampleSpecification,
} from '@ld-erp/shared'
import { requestPools } from './samplePool.service'
import { sampleNeeds } from './sampleSourcing.service'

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
