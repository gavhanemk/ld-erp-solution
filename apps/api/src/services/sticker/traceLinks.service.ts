import { Prisma, type PrismaClient, type TraceKind } from '@prisma/client'

/*
 * The identity chain (docs/16 §2.2, R30): one row per parent → child, written
 * in the same transaction that makes the child. This file is the only writer
 * of trace_links. Nothing is ever deleted: an undo marks its links reversed.
 */

type Db = Prisma.TransactionClient | PrismaClient

export interface LinkInput {
  parentKind: TraceKind
  parentCode: string
  childKind: TraceKind
  childCode: string
  /** Metres from a roll, plies, pieces. */
  qty: number | Prisma.Decimal
  /** The unit's code, as in Units of Measure. */
  uom: string
  /** What made it: GRN, SPLIT, BUNDLE, TAG, DISPATCH… */
  eventType: string
  /** The row that made it. */
  eventId: string
}

/**
 * The inward documents a sticker is born from, by the package's sourceType,
 * and the event its link is written under. A sticker labelled from loose stock
 * ('STOCK'), a split piece and a merge have no document parent: a split's
 * parent is the package it was cut from, a merge's the packages put into it.
 */
export const DOCUMENT_SOURCE_EVENT: Record<string, string> = {
  GRN: 'GRN',
  CUSTOMER_GRN: 'CGRN',
  STOCK_IN: 'STOCK_IN',
  OPENING: 'OPENING',
  JOB_WORK_RETURN: 'JW_RETURN',
  MR_RETURN: 'FLOOR_RETURN',
}

/** Writes the links; one already written for the same event, parent and child is left as it is. */
export async function writeLinks(db: Db, links: LinkInput[]): Promise<number> {
  const rows = links
    .filter((l) => l.parentCode && l.childCode && l.eventId)
    .map((l) => ({ ...l, qty: new Prisma.Decimal(l.qty.toString()), uom: l.uom || 'pcs' }))
  if (!rows.length) return 0
  const r = await db.traceLink.createMany({ data: rows, skipDuplicates: true })
  return r.count
}

/**
 * Marks the links an event made as undone. They stay on file and stop
 * counting. `parentKind` narrows it to one kind of parent, where an undo puts
 * back only some of what the event moved.
 */
export async function reverseLinks(db: Db, eventType: string, eventIds: string[], opts: { parentKind?: TraceKind; at?: Date } = {}): Promise<number> {
  if (!eventIds.length) return 0
  const r = await db.traceLink.updateMany({
    where: { eventType, eventId: { in: eventIds }, reversedAt: null, ...(opts.parentKind ? { parentKind: opts.parentKind } : {}) },
    data: { reversedAt: opts.at ?? new Date() },
  })
  return r.count
}

/** One step of a sticker's history: a link, and how many steps it is from where the walk began. */
export interface LineageStep {
  parentKind: TraceKind
  parentCode: string
  childKind: TraceKind
  childCode: string
  qty: number
  uom: string
  eventType: string
  depth: number
}

/**
 * Where a sticker came from (up) or where it went (down), as far as `maxDepth`
 * steps: one recursive query over the links that were not undone. Each kind
 * and code is visited once, so a link written by mistake in a circle cannot
 * keep the walk going.
 */
export async function lineage(db: Db, start: { kind: TraceKind; code: string }, dir: 'up' | 'down', maxDepth: number): Promise<LineageStep[]> {
  const depth = Math.max(1, Math.min(50, Math.floor(maxDepth)))
  const self = `${start.kind}:${start.code}`
  const rows =
    dir === 'up'
      ? await db.$queryRaw<Array<LineageStep & { qty: Prisma.Decimal }>>`
          WITH RECURSIVE walk AS (
            SELECT l."parentKind", l."parentCode", l."childKind", l."childCode", l.qty, l.uom, l."eventType", 1 AS depth,
                   ARRAY[${self}::text, l."parentKind"::text || ':' || l."parentCode"] AS seen
            FROM ld_erp.trace_links l
            WHERE l."childKind" = ${start.kind}::ld_erp."TraceKind" AND l."childCode" = ${start.code} AND l."reversedAt" IS NULL
            UNION ALL
            SELECT l."parentKind", l."parentCode", l."childKind", l."childCode", l.qty, l.uom, l."eventType", w.depth + 1,
                   w.seen || (l."parentKind"::text || ':' || l."parentCode")
            FROM walk w
            JOIN ld_erp.trace_links l ON l."childKind" = w."parentKind" AND l."childCode" = w."parentCode"
            WHERE l."reversedAt" IS NULL AND w.depth < ${depth}
              AND NOT (l."parentKind"::text || ':' || l."parentCode") = ANY(w.seen)
          )
          SELECT "parentKind", "parentCode", "childKind", "childCode", qty, uom, "eventType", MIN(depth)::int AS depth
          FROM walk GROUP BY "parentKind", "parentCode", "childKind", "childCode", qty, uom, "eventType"
          ORDER BY depth, "parentCode"`
      : await db.$queryRaw<Array<LineageStep & { qty: Prisma.Decimal }>>`
          WITH RECURSIVE walk AS (
            SELECT l."parentKind", l."parentCode", l."childKind", l."childCode", l.qty, l.uom, l."eventType", 1 AS depth,
                   ARRAY[${self}::text, l."childKind"::text || ':' || l."childCode"] AS seen
            FROM ld_erp.trace_links l
            WHERE l."parentKind" = ${start.kind}::ld_erp."TraceKind" AND l."parentCode" = ${start.code} AND l."reversedAt" IS NULL
            UNION ALL
            SELECT l."parentKind", l."parentCode", l."childKind", l."childCode", l.qty, l.uom, l."eventType", w.depth + 1,
                   w.seen || (l."childKind"::text || ':' || l."childCode")
            FROM walk w
            JOIN ld_erp.trace_links l ON l."parentKind" = w."childKind" AND l."parentCode" = w."childCode"
            WHERE l."reversedAt" IS NULL AND w.depth < ${depth}
              AND NOT (l."childKind"::text || ':' || l."childCode") = ANY(w.seen)
          )
          SELECT "parentKind", "parentCode", "childKind", "childCode", qty, uom, "eventType", MIN(depth)::int AS depth
          FROM walk GROUP BY "parentKind", "parentCode", "childKind", "childCode", qty, uom, "eventType"
          ORDER BY depth, "childCode"`
  return rows.map((r) => ({ ...r, qty: Number(r.qty), depth: Number(r.depth) }))
}

/** The links one step up and one step down: what the sticker page shows before anything is opened. */
export async function neighbours(db: Db, kind: TraceKind, code: string): Promise<{ up: LineageStep[]; down: LineageStep[] }> {
  const [from, to] = await Promise.all([
    db.traceLink.findMany({ where: { childKind: kind, childCode: code, reversedAt: null }, orderBy: { createdAt: 'asc' } }),
    db.traceLink.findMany({ where: { parentKind: kind, parentCode: code, reversedAt: null }, orderBy: [{ createdAt: 'asc' }, { childCode: 'asc' }] }),
  ])
  const shape = (l: (typeof from)[number]): LineageStep => ({
    parentKind: l.parentKind, parentCode: l.parentCode, childKind: l.childKind, childCode: l.childCode, qty: Number(l.qty), uom: l.uom, eventType: l.eventType, depth: 1,
  })
  return { up: from.map(shape), down: to.map(shape) }
}
