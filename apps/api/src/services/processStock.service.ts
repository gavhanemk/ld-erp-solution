import type { Prisma, WipBucket } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { PLACE, TERMINAL } from './wip.service'

/*
 * Inventory → Process Stock (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §5):
 * where every order's pieces are on the production floor now, stage by stage
 * and size by size. Read from the floor ledger — the same entries the
 * Production Floor works from — so the two never disagree. Nothing moves
 * here: pieces move only through the production flow (transfer cards,
 * count-in, work, packing).
 *
 * Until 15 Dec 2026 this page read the stock ledger at each process's floor
 * and moved pieces on with a stock transfer ("Move pieces"); those moves stay
 * in history and in Track & Trace.
 */

type Db = Prisma.TransactionClient | typeof prisma

/**
 * Pieces at a stage now: every bucket the floor has not finished with (not TERMINAL) — on the way there,
 * in hand, done, in rework, waiting for a decision, short, set aside as B-grade. Derived from the floor's
 * own list, so Process Stock and the Production Floor keep counting the same pieces.
 */
const AT_STAGE = (Object.keys(PLACE) as WipBucket[]).filter((b) => !TERMINAL.includes(b))
/** Packed into finished goods: off the floor. Written-off pieces (SCRAPPED) are neither. */
const PACKED: WipBucket[] = ['PACKED', 'PACKED_B']

export interface ProcessStockFilters {
  /** Order, sales order, old order reference, style or colour. */
  q?: string
  /** A stage (department): only order lines with pieces there now. */
  stageId?: string
  brandId?: string
  /** Only order lines with pieces on the floor now. */
  withPieces?: boolean
}

export interface ProcessStockRow {
  /** The order line the row is: an order can have two lines of one style and colour (two sales order lines). */
  moLineId: string
  moId: string
  moNumber: string
  /** The old order reference an opening gave this order. */
  openingRef: string | null
  soNumber: string | null
  /** Made by an opening entry. */
  opening: boolean
  style: string
  colour: string
  jobCardId: string | null
  /** Where its link opens the job card: the furthest stage holding pieces, else the first. */
  stepId: string
  /** Pieces at each stage now, by department; stages holding none are left out. */
  byStage: Record<string, number>
  packed: number
  /** On the floor and packed. */
  total: number
  sizes: Array<{ size: string; byStage: Record<string, number>; packed: number }>
}

export interface ProcessStock {
  /**
   * The stages of the orders searched for (by text and brand), in route order,
   * with their pieces there now; with `packed`, the page's summary. A stage or
   * "only with pieces" narrows the rows, not these.
   */
  stages: Array<{ key: string; name: string; pieces: number }>
  packed: number
  rows: ProcessStockRow[]
}

type Pieces = { byStage: Record<string, number>; packed: number }
const add = (to: Record<string, number>, key: string, qty: number) => {
  to[key] = (to[key] ?? 0) + qty
}
const nonZero = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== 0))
const sum = (r: Record<string, number>) => Object.values(r).reduce((n, v) => n + v, 0)

/**
 * One row per production order line (style · colour) of the released orders
 * not yet closed: its pieces at each stage now, its packed pieces, and the
 * same size by size. The same four reads however many orders there are —
 * the order lines, their steps, one grouped read of the floor ledger, the
 * sizes — never one per order.
 */
export async function processStock(filters: ProcessStockFilters, db: Db = prisma): Promise<ProcessStock> {
  const q = filters.q?.trim()
  const like = (v: string) => ({ contains: v, mode: 'insensitive' as const })
  const lines = await db.mOLine.findMany({
    where: {
      mo: { status: { notIn: ['DRAFT', 'CLOSED'] }, steps: { some: {} }, ...(filters.brandId ? { brandId: filters.brandId } : {}) },
      ...(q
        ? {
            OR: [
              { mo: { moNumber: like(q) } },
              { mo: { openingRef: like(q) } },
              { mo: { so: { soNumber: like(q) } } },
              { style: { code: like(q) } },
              { style: { name: like(q) } },
              { color: like(q) },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      moId: true,
      color: true,
      style: { select: { code: true } },
      jobCard: { select: { id: true } },
      mo: { select: { moNumber: true, openingRef: true, openingEntryId: true, so: { select: { soNumber: true } } } },
    },
  })
  const moIds = [...new Set(lines.map((l) => l.moId))]
  const [steps, held] = await Promise.all([
    db.mOStep.findMany({
      where: { moId: { in: moIds } },
      orderBy: { sequence: 'asc' },
      select: { id: true, moId: true, sequence: true, departmentId: true, department: { select: { name: true } } },
    }),
    moIds.length
      ? db.wipEntry.groupBy({
          by: ['moLineId', 'stepId', 'sizeId', 'bucket'],
          where: { moId: { in: moIds }, bucket: { in: [...AT_STAGE, ...PACKED] } },
          _sum: { qty: true },
        })
      : [],
  ])
  const sizeIds = [...new Set(held.map((h) => h.sizeId).filter((s): s is string => Boolean(s)))]
  const sizes = sizeIds.length ? await db.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true, sequence: true } }) : []
  const sizeById = new Map(sizes.map((s) => [s.id, s]))
  const stepById = new Map(steps.map((s) => [s.id, s]))

  // The stages in route order: each department at its average place along the routes shown.
  const routes = new Map<string, typeof steps>()
  for (const s of steps) {
    const route = routes.get(s.moId)
    if (route) route.push(s)
    else routes.set(s.moId, [s])
  }
  const place = new Map<string, { name: string; total: number; n: number }>()
  for (const route of routes.values()) {
    route.forEach((s, i) => {
      const p = place.get(s.departmentId) ?? { name: s.department.name, total: 0, n: 0 }
      p.total += route.length > 1 ? i / (route.length - 1) : 0
      p.n += 1
      place.set(s.departmentId, p)
    })
  }
  const stages = [...place.entries()]
    .map(([key, p]) => ({ key, name: p.name, at: p.total / p.n }))
    .sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))

  // Each line's pieces, stage by stage and size by size, and the furthest step holding any on the floor.
  type Line = Pieces & { sizes: Map<string | null, Pieces>; furthest: { sequence: number; id: string } | null }
  const byLine = new Map<string, Line>(lines.map((l) => [l.id, { byStage: {}, packed: 0, sizes: new Map(), furthest: null }]))
  for (const h of held) {
    const qty = h._sum.qty ?? 0
    const line = byLine.get(h.moLineId)
    const step = stepById.get(h.stepId)
    if (!qty || !line || !step) continue
    const size = line.sizes.get(h.sizeId) ?? { byStage: {}, packed: 0 }
    line.sizes.set(h.sizeId, size)
    if (PACKED.includes(h.bucket)) {
      line.packed += qty
      size.packed += qty
      continue
    }
    add(line.byStage, step.departmentId, qty)
    add(size.byStage, step.departmentId, qty)
    if (qty > 0 && (!line.furthest || step.sequence > line.furthest.sequence)) line.furthest = { sequence: step.sequence, id: step.id }
  }

  const sizeOrder = (id: string | null) => (id ? (sizeById.get(id)?.sequence ?? 999) : 1000)
  const found: ProcessStockRow[] = lines
    .map((l) => {
      const line = byLine.get(l.id)!
      const byStage = nonZero(line.byStage)
      return {
        moLineId: l.id,
        moId: l.moId,
        moNumber: l.mo.moNumber,
        openingRef: l.mo.openingRef,
        soNumber: l.mo.so?.soNumber ?? null,
        opening: Boolean(l.mo.openingEntryId || l.mo.openingRef),
        style: l.style.code,
        colour: l.color,
        jobCardId: l.jobCard?.id ?? null,
        stepId: line.furthest?.id ?? routes.get(l.moId)?.[0]?.id ?? '',
        byStage,
        packed: line.packed,
        total: sum(byStage) + line.packed,
        sizes: [...line.sizes.entries()]
          .filter(([, s]) => s.packed !== 0 || Object.values(s.byStage).some((v) => v !== 0))
          .sort(([x], [y]) => sizeOrder(x) - sizeOrder(y))
          .map(([id, s]) => ({ size: (id && sizeById.get(id)?.code) || '—', byStage: nonZero(s.byStage), packed: s.packed })),
      }
    })
    .sort((a, b) => a.moNumber.localeCompare(b.moNumber) || a.style.localeCompare(b.style) || a.colour.localeCompare(b.colour))

  // The summary is of every order searched for: picking a stage, or only those with pieces, narrows the rows, not the totals.
  const pieces: Record<string, number> = {}
  for (const r of found) for (const [k, v] of Object.entries(r.byStage)) add(pieces, k, v)
  return {
    stages: stages.map((s) => ({ key: s.key, name: s.name, pieces: pieces[s.key] ?? 0 })),
    packed: found.reduce((n, r) => n + r.packed, 0),
    rows: found.filter((r) => (!filters.withPieces || r.total - r.packed > 0) && (!filters.stageId || (r.byStage[filters.stageId] ?? 0) > 0)),
  }
}
