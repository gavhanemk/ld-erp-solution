import type { Prisma } from '@prisma/client'
import { closeOutSettled, type SampleNeed } from '@ld-erp/shared'
import { requestPools } from './samplePool.service'
import { sampleNeeds } from './sampleSourcing.service'

type Tx = Prisma.TransactionClient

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
  const q = f.q?.trim() ?? ''
  const like = { contains: q, mode: 'insensitive' as const }
  const requests = await tx.sampleRequest.findMany({
    where: {
      deletedAt: null,
      // Only a released round can have bought or issued anything.
      rounds: { some: { releasedAt: { not: null } } },
      ...(q
        ? {
            OR: [
              { number: like },
              { title: like },
              { buyerStyleRef: like },
              { customer: { name: like } },
              { style: { code: like } },
            ],
          }
        : {}),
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
