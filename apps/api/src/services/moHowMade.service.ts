import type { Prisma, PrismaClient } from '@prisma/client'
import { makeModeOf, planStages, type JobWorkPlan, type MakeMode } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'

/**
 * How an order is made (job work design Part 2, 30 Dec 2026, the owner): our factory, some processes outside, or a
 * complete outsource, and the job worker each outside stage goes to. The rule itself is shared
 * (packages/shared/src/outsource.ts), so Set up stages shows what is saved here.
 */

type Db = PrismaClient | Prisma.TransactionClient

const num = (v: Prisma.Decimal | number | string | null | undefined) => (v == null ? null : Number(v))

/** A BOM's job work rows as a plan, with the names the screens show. */
export interface NamedPlan extends JobWorkPlan {
  jobWorkerName: string | null
  rows: Array<JobWorkPlan['rows'][number] & { process: string; jobWorkerName: string | null }>
}

/**
 * What a BOM's costing says about job work: its Complete outsource row, its process rows, or none. A job worker
 * since switched off, or no longer marked Job worker, reads as not chosen.
 */
export async function bomJobWorkPlan(db: Db, bomId: string): Promise<NamedPlan> {
  const rows = await db.bOMCostLine.findMany({
    where: { bomId, kind: 'JOB_WORK' },
    orderBy: { sortOrder: 'asc' },
    select: {
      value: true,
      completeOutsource: true,
      operationId: true,
      operation: { select: { name: true } },
      supplier: { select: { id: true, name: true, isActive: true, isJobWorker: true } },
    },
  })
  const worker = (s: (typeof rows)[number]['supplier']) => (s && s.isActive && s.isJobWorker ? s : null)
  const complete = rows.find((r) => r.completeOutsource)
  if (complete) {
    const w = worker(complete.supplier)
    return { mode: 'COMPLETE_OUTSOURCE', jobWorkerId: w?.id ?? null, jobWorkerName: w?.name ?? null, rate: num(complete.value) || null, rows: [] }
  }
  const processRows = rows.filter((r) => r.operationId)
  return {
    mode: processRows.length ? 'SOME_OUTSIDE' : 'IN_HOUSE',
    jobWorkerId: null,
    jobWorkerName: null,
    rate: null,
    rows: processRows.map((r) => {
      const w = worker(r.supplier)
      return { operationId: r.operationId!, process: r.operation?.name ?? '', jobWorkerId: w?.id ?? null, jobWorkerName: w?.name ?? null, rate: num(r.value) || null }
    }),
  }
}

/** The BOM an order's plan is read from: its first line's that has one. */
async function moBomId(db: Db, moId: string) {
  const line = await db.mOLine.findFirst({ where: { moId, bomId: { not: null } }, orderBy: { id: 'asc' }, select: { bomId: true } })
  return line?.bomId ?? null
}

/**
 * An order's plan: its own choice (and, for a complete outsource, its job worker and rate), with its BOM's job work
 * rows for the processes sent out one by one.
 */
export async function moJobWorkPlan(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: { makeMode: true, outsourceRate: true, outsourceJobWorker: { select: { id: true, name: true } } },
  })
  const bomId = await moBomId(db, moId)
  const bom = bomId ? await bomJobWorkPlan(db, bomId) : null
  return {
    mode: mo.makeMode as MakeMode | null,
    jobWorkerId: mo.outsourceJobWorker?.id ?? null,
    jobWorkerName: mo.outsourceJobWorker?.name ?? null,
    rate: num(mo.outsourceRate),
    rows: bom?.rows ?? [],
    bomId,
    /** What the BOM itself says, for the window to show where the preset came from. */
    bom,
  }
}

/** The order's stages, as the shared rule reads them. */
async function stagesOf(db: Db, moId: string) {
  const steps = await db.mOStep.findMany({
    where: { moId },
    orderBy: { sequence: 'asc' },
    select: { id: true, sequence: true, name: true, kind: true, isQcStep: true, operationId: true, execution: true, jobWorkerId: true, ratePerPiece: true },
  })
  return steps.map((s) => ({ ...s, ratePerPiece: num(s.ratePerPiece) }))
}

/**
 * Puts the order's choice on its stages: which go out, and to whom. Nothing when the order has no choice stored
 * (made before it existed): its stages stay as the routing has them.
 */
export async function applyMakePlan(tx: Prisma.TransactionClient, moId: string) {
  const plan = await moJobWorkPlan(tx, moId)
  if (!plan.mode) return
  const steps = await stagesOf(tx, moId)
  const planned = planStages(steps, plan)
  for (const [i, s] of steps.entries()) {
    const p = planned[i]
    if (p.execution === s.execution && p.jobWorkerId === s.jobWorkerId && p.ratePerPiece === s.ratePerPiece) continue
    await tx.mOStep.update({ where: { id: s.id }, data: { execution: p.execution, jobWorkerId: p.jobWorkerId, ratePerPiece: p.ratePerPiece, ...(p.execution !== s.execution ? { workstationId: null } : {}) } })
  }
}

/** After the stages were changed one by one: the choice follows them (never taken up to a complete outsource). */
export async function syncMakeMode(tx: Prisma.TransactionClient, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { makeMode: true } })
  if (!mo.makeMode) return
  const steps = await stagesOf(tx, moId)
  const now = makeModeOf(steps, mo.makeMode)
  if (now !== mo.makeMode) await tx.manufacturingOrder.update({ where: { id: moId }, data: { makeMode: now, ...(now !== 'COMPLETE_OUTSOURCE' ? { outsourceJobWorkerId: null, outsourceRate: null } : {}) } })
}

/** What has gone out to a job worker on the order: once anything has, how it is made stays as it is. */
export async function howMadeBlock(db: Db, moId: string) {
  const [challan, order] = await Promise.all([
    db.jobWorkChallan.findFirst({ where: { OR: [{ moId }, { order: { moId } }], status: { not: 'CANCELLED' } }, select: { challanNumber: true } }),
    db.jobWorkOrder.findFirst({ where: { moId, status: { notIn: ['DRAFT', 'CANCELLED'] } }, select: { orderNumber: true } }),
  ])
  if (challan) return `${challan.challanNumber} has gone out to a job worker for this order, so how it is made stays as it is.`
  if (order) return `${order.orderNumber} has given work on this order to a job worker, so how it is made stays as it is.`
  return null
}

export async function assertHowMadeOpen(db: Db, moId: string) {
  const block = await howMadeBlock(db, moId)
  if (block) throw new AppError(block, 409, 'HOW_MADE_FIXED')
}

/** Job workers picked for an order: each must be a supplier marked Job worker, and in use. */
export async function assertJobWorkers(db: Db, ids: Array<string | null | undefined>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))]
  if (!wanted.length) return
  const found = await db.supplier.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, isActive: true, isJobWorker: true } })
  for (const id of wanted) {
    const s = found.find((f) => f.id === id)
    if (!s) throw new AppError('One of those job workers no longer exists.', 400, 'MO_JOB_WORKER_INACTIVE')
    if (!s.isActive) throw new AppError(`${s.name} is switched off in Masters → Suppliers. Pick another job worker.`, 400, 'MO_JOB_WORKER_INACTIVE')
    if (!s.isJobWorker) throw new AppError(`${s.name} is not marked Job worker in Masters → Suppliers. Tick Job worker on it, or pick another.`, 400, 'MO_JOB_WORKER_INACTIVE')
  }
}
