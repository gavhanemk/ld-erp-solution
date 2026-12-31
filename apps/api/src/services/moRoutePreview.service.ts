import type { Prisma, PrismaClient } from '@prisma/client'
import { routingsFor } from './route.service'

/**
 * The stages an order goes through, for How it's made on the MO form and the order's Job Work tab (job work design
 * Part 2, 31 Dec 2026, the owner: "display both in-house and outsourced processes, quantities and costs"). Before
 * its stages are loaded, the routing Set up stages will offer (the best fit for its styles, as
 * GET /production/routings/for ranks them) or the one the order names; after, the order's own stages. Reads only.
 */

type Db = PrismaClient | Prisma.TransactionClient

const num = (v: Prisma.Decimal | number | string | null | undefined) => (v == null ? null : Number(v))

export interface PreviewStage {
  sequence: number
  operationId: string
  name: string
  kind: string
  isQcStep: boolean
  department: string | null
  /** The department it is worked in: whose materials it uses (job work design Part 3). */
  departmentId: string | null
  /** Where the routing (or, once loaded, the order) does it. */
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorkerId: string | null
  jobWorkerName: string | null
  /** The stage's own ₹ per piece: on our floor a contractor's, outside the job worker's. */
  ratePerPiece: number | null
  /** The process's usual job work rate (Masters → Processes), for a stage sent out with no rate of its own. */
  jobWorkRate: number | null
}

/**
 * The routing the stages come from, and whom it is for (31 Dec 2026, the owner: "from where routing processes are
 * coming"): one style's own (`style`), every style of a category, or any style — so the form can say so and offer to
 * change it in place, or to copy a shared one for the style.
 */
export interface RouteSource {
  id: string
  code: string
  name: string
  styleId: string | null
  style: { code: string } | null
  category: string | null
}

export interface RoutePreview {
  routing: RouteSource | null
  /** ORDER: the order's own stages · ROUTING: the routing it names · SUGGESTED: the one Set up stages will offer. */
  from: 'ORDER' | 'ROUTING' | 'SUGGESTED' | null
  stages: PreviewStage[]
}

const none: RoutePreview = { routing: null, from: null, stages: [] }

type RoutingStepRow = {
  sequence: number
  operationId: string
  isQcStep: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  ratePerPiece: Prisma.Decimal | null
  operation: { name: string; kind: string; jobWorkRate: Prisma.Decimal | null }
  departmentId?: string | null
  department: { id?: string; name: string } | null
}

const fromRoutingSteps = (steps: RoutingStepRow[]): PreviewStage[] =>
  steps.map((s, i) => ({
    sequence: i + 1,
    operationId: s.operationId,
    name: s.operation.name,
    kind: s.operation.kind,
    isQcStep: s.isQcStep || s.operation.kind === 'QC',
    department: s.department?.name ?? null,
    departmentId: s.departmentId ?? s.department?.id ?? null,
    execution: s.execution,
    jobWorkerId: null,
    jobWorkerName: null,
    ratePerPiece: num(s.ratePerPiece),
    jobWorkRate: num(s.operation.jobWorkRate),
  }))

const sourceOf = (r: { id: string; code: string; name: string; styleId: string | null; category: string | null; style: { code: string } | null }): RouteSource => ({
  id: r.id,
  code: r.code,
  name: r.name,
  styleId: r.styleId,
  style: r.style ? { code: r.style.code } : null,
  category: r.category?.trim() || null,
})
const sourceSelect = { id: true, code: true, name: true, styleId: true, category: true, style: { select: { code: true } } } as const

/** The routing Set up stages will offer for these styles: the best that fits. */
export async function routeForStyles(db: Db, styleIds: string[]): Promise<RoutePreview> {
  if (!styleIds.length) return none
  const best = (await routingsFor(db, styleIds)).find((r) => !r.problem)
  if (!best) return none
  return { routing: sourceOf(best), from: 'SUGGESTED', stages: fromRoutingSteps(best.steps as RoutingStepRow[]) }
}

/** A BOM's style: the routing its order would be offered. */
export async function routeForBom(db: Db, bomId: string): Promise<RoutePreview> {
  const bom = await db.bOM.findUnique({ where: { id: bomId }, select: { styleId: true } })
  return bom?.styleId ? routeForStyles(db, [bom.styleId]) : none
}

/** An order's stages: its own once loaded, else its routing's, else the one Set up stages will offer. */
export async function routeForMo(db: Db, moId: string): Promise<RoutePreview> {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      routing: { select: { ...sourceSelect, isActive: true } },
      lines: { select: { styleId: true } },
      steps: {
        orderBy: { sequence: 'asc' },
        select: {
          sequence: true,
          operationId: true,
          name: true,
          kind: true,
          isQcStep: true,
          execution: true,
          ratePerPiece: true,
          jobWorker: { select: { id: true, name: true } },
          department: { select: { id: true, name: true } },
          operation: { select: { jobWorkRate: true } },
        },
      },
    },
  })
  if (!mo) return none
  if (mo.steps.length) {
    return {
      routing: mo.routing ? sourceOf(mo.routing) : null,
      from: 'ORDER',
      stages: mo.steps.map((s) => ({
        sequence: s.sequence,
        operationId: s.operationId,
        name: s.name,
        kind: s.kind,
        isQcStep: s.isQcStep,
        department: s.department?.name ?? null,
        departmentId: s.department?.id ?? null,
        execution: s.execution,
        jobWorkerId: s.execution === 'OUTSOURCED' ? (s.jobWorker?.id ?? null) : null,
        jobWorkerName: s.execution === 'OUTSOURCED' ? (s.jobWorker?.name ?? null) : null,
        ratePerPiece: num(s.ratePerPiece),
        jobWorkRate: num(s.operation.jobWorkRate),
      })),
    }
  }
  if (mo.routing?.isActive) {
    const steps = await db.routingStep.findMany({
      where: { routingId: mo.routing.id },
      orderBy: { sequence: 'asc' },
      select: {
        sequence: true,
        operationId: true,
        isQcStep: true,
        execution: true,
        ratePerPiece: true,
        operation: { select: { name: true, kind: true, jobWorkRate: true } },
        department: { select: { id: true, name: true } },
      },
    })
    return { routing: sourceOf(mo.routing), from: 'ROUTING', stages: fromRoutingSteps(steps) }
  }
  return routeForStyles(db, [...new Set(mo.lines.map((l) => l.styleId).filter((x): x is string => !!x))])
}

/** What the BOM costs for our own labour, ₹ for one piece (its Labour rows), for the in-house side of the costing. */
export async function bomLabourPerPiece(db: Db, bomId: string | null): Promise<number | null> {
  if (!bomId) return null
  const rows = await db.bOMCostLine.findMany({ where: { bomId, kind: 'LABOUR' }, select: { amount: true } })
  return rows.length ? Math.round(rows.reduce((t, r) => t + Number(r.amount), 0) * 100) / 100 : null
}
