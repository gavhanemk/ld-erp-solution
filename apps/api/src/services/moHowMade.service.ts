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

/**
 * A BOM's job worker and job work charge as one pair (31 Dec 2026, the owner: "if Job Work Charges and Job Worker Name
 * are entered/selected in BOM, automatically pre-fill both fields in SO and MO forms"): its Complete outsource row's;
 * else the job worker its job work rows name, when they name only one, at their ₹ per piece together.
 */
export interface JobWorkPair {
  jobWorkerId: string | null
  jobWorkerName: string | null
  rate: number | null
}

/** A BOM's job work rows as a plan, with the names the screens show. */
export interface NamedPlan extends JobWorkPlan {
  jobWorkerName: string | null
  rows: Array<JobWorkPlan['rows'][number] & { process: string; jobWorkerName: string | null }>
  pair: JobWorkPair
  /** The process rows read as the whole garment, none of them being a stage of the route (readAgainstRoute). */
  whole?: boolean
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
    const pair = { jobWorkerId: w?.id ?? null, jobWorkerName: w?.name ?? null, rate: num(complete.value) || null }
    return { mode: 'COMPLETE_OUTSOURCE', ...pair, rows: [], pair }
  }
  const processRows = rows.filter((r) => r.operationId)
  // One job worker named on every row that names one; the rates together, as the BOM's job work per piece.
  const named = [...new Map(rows.map((r) => worker(r.supplier)).filter((w): w is NonNullable<typeof w> => !!w).map((w) => [w.id, w])).values()]
  const total = rows.reduce((s, r) => s + (num(r.value) ?? 0), 0)
  const pair = { jobWorkerId: named.length === 1 ? named[0].id : null, jobWorkerName: named.length === 1 ? named[0].name : null, rate: total > 0 ? Math.round(total * 100) / 100 : null }
  return {
    mode: processRows.length ? 'SOME_OUTSIDE' : 'IN_HOUSE',
    jobWorkerId: null,
    jobWorkerName: null,
    rate: null,
    pair,
    rows: processRows.map((r) => {
      const w = worker(r.supplier)
      return { operationId: r.operationId!, process: r.operation?.name ?? '', jobWorkerId: w?.id ?? null, jobWorkerName: w?.name ?? null, rate: num(r.value) || null }
    }),
  }
}

/**
 * The BOM's plan as the new MO form reads it against the route its stages come from (31 Dec 2026): job work rows on
 * processes none of which is a stage of the route — the Job Work process itself, say — cannot go out stage by stage,
 * so they are the whole garment at the job worker, at the BOM's job work charge. Anything else is as the BOM says.
 */
export function readAgainstRoute(plan: NamedPlan, stageOperationIds: string[]): NamedPlan {
  if (plan.mode !== 'SOME_OUTSIDE' || !stageOperationIds.length) return plan
  const on = new Set(stageOperationIds)
  if (plan.rows.some((r) => on.has(r.operationId))) return plan
  return { ...plan, mode: 'COMPLETE_OUTSOURCE', jobWorkerId: plan.pair.jobWorkerId, jobWorkerName: plan.pair.jobWorkerName, rate: plan.pair.rate, whole: true }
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
    select: {
      makeMode: true,
      outsourceRate: true,
      outsourceJobWorker: { select: { id: true, name: true, isActive: true, isJobWorker: true } },
      outsideProcesses: {
        orderBy: { sortOrder: 'asc' },
        select: { operationId: true, rate: true, operation: { select: { name: true } }, jobWorker: { select: { id: true, name: true, isActive: true, isJobWorker: true } } },
      },
    },
  })
  const bomId = await moBomId(db, moId)
  const bom = bomId ? await bomJobWorkPlan(db, bomId) : null
  // A job worker since switched off, or no longer marked one, is not put on stages: they are picked when sent.
  const fit = <T extends { isActive: boolean; isJobWorker: boolean }>(x: T | null) => (x && x.isActive && x.isJobWorker ? x : null)
  const w = fit(mo.outsourceJobWorker)
  // Some processes outside, chosen on the order: exactly those go out. None stored (an order from before): the BOM's.
  const own = mo.makeMode === 'SOME_OUTSIDE' && mo.outsideProcesses.length > 0
  const ownRows = mo.outsideProcesses.map((r) => {
    const jw = fit(r.jobWorker)
    return { operationId: r.operationId, process: r.operation.name, jobWorkerId: jw?.id ?? null, jobWorkerName: jw?.name ?? null, rate: num(r.rate) }
  })
  return {
    mode: mo.makeMode as MakeMode | null,
    jobWorkerId: w?.id ?? null,
    jobWorkerName: w?.name ?? null,
    rate: num(mo.outsourceRate),
    rows: own ? ownRows : (bom?.rows ?? []),
    exact: own,
    bomId,
    /** What the BOM itself says, for the window to show where the preset came from. */
    bom,
  }
}

type OutsideRow = { operationId: string; jobWorkerId?: string | null; rate?: number | null }

const sameRows = (a: Array<{ operationId: string; jobWorkerId: string | null; rate: number | null }>, b: typeof a) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * Writes the processes an order sends out when only some go outside, as the MO form sent them (31 Dec 2026). Left
 * out (an older form), they stay as they are. Another choice than Some processes outside clears them. A job worker
 * newly picked must be in use; a rate left out (someone who may not see costs) keeps the order's, else the BOM's.
 * Once work has gone out a change is refused, as How it's made is fixed then. Says whether anything changed.
 */
export async function setOutsideProcesses(tx: Prisma.TransactionClient, moId: string, mode: MakeMode | undefined, sent: OutsideRow[] | undefined) {
  if (!mode) return false
  const had = (await tx.mOOutsideProcess.findMany({ where: { moId }, orderBy: { sortOrder: 'asc' }, select: { operationId: true, jobWorkerId: true, rate: true } })).map((r) => ({
    operationId: r.operationId,
    jobWorkerId: r.jobWorkerId,
    rate: num(r.rate),
  }))
  let next = had
  if (mode !== 'SOME_OUTSIDE') next = []
  else if (sent) {
    if (!sent.length) throw new AppError('Tick at least one process done outside, or choose Our factory.', 400, 'OUTSIDE_NONE')
    const ids = sent.map((r) => r.operationId)
    if (new Set(ids).size !== ids.length) throw new AppError('The same process is ticked twice.', 400, 'OUTSIDE_TWICE')
    const found = await tx.operation.count({ where: { id: { in: ids } } })
    if (found !== ids.length) throw new AppError('One of those processes no longer exists. Pick it again.', 400, 'INVALID_OPERATION')
    const before = new Map(had.map((r) => [r.operationId, r]))
    await assertJobWorkers(tx, sent.map((r) => (r.jobWorkerId && r.jobWorkerId !== before.get(r.operationId)?.jobWorkerId ? r.jobWorkerId : null)))
    const bomId = sent.some((r) => r.rate === undefined) ? await moBomId(tx, moId) : null
    const bomRows = bomId ? (await bomJobWorkPlan(tx, bomId)).rows : []
    next = sent.map((r) => ({
      operationId: r.operationId,
      jobWorkerId: r.jobWorkerId ?? null,
      rate: r.rate !== undefined ? r.rate : (before.get(r.operationId)?.rate ?? bomRows.find((b) => b.operationId === r.operationId)?.rate ?? null),
    }))
  }
  if (sameRows(had, next)) return false
  await assertHowMadeOpen(tx, moId)
  await writeOutsideRows(tx, moId, next)
  return true
}

async function writeOutsideRows(tx: Prisma.TransactionClient, moId: string, rows: Array<{ operationId: string; jobWorkerId: string | null; rate: number | null }>) {
  await tx.mOOutsideProcess.deleteMany({ where: { moId } })
  if (rows.length) await tx.mOOutsideProcess.createMany({ data: rows.map((r, i) => ({ moId, operationId: r.operationId, jobWorkerId: r.jobWorkerId, rate: r.rate, sortOrder: i })) })
}

/** The order's stages, as the shared rule reads them. */
async function stagesOf(db: Db, moId: string) {
  const steps = await db.mOStep.findMany({
    where: { moId },
    orderBy: { sequence: 'asc' },
    select: { id: true, sequence: true, name: true, kind: true, isQcStep: true, operationId: true, execution: true, jobWorkerId: true, ratePerPiece: true, workstation: { select: { supplierId: true } } },
  })
  return steps.map((s) => ({ ...s, ratePerPiece: num(s.ratePerPiece) }))
}

/**
 * A stage's unit, kept only while it still fits: done where it was, and (done outside) a unit of the job worker it
 * now goes to. A unit of another job worker's would send the work to the wrong place.
 */
export const unitStillFits = (was: { execution: string; unitSupplierId: string | null | undefined }, now: { execution: string; jobWorkerId: string | null }) =>
  now.execution === was.execution && !(now.execution === 'OUTSOURCED' && now.jobWorkerId && was.unitSupplierId && was.unitSupplierId !== now.jobWorkerId)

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
    const keepUnit = unitStillFits({ execution: s.execution, unitSupplierId: s.workstation?.supplierId }, p)
    await tx.mOStep.update({ where: { id: s.id }, data: { execution: p.execution, jobWorkerId: p.jobWorkerId, ratePerPiece: p.ratePerPiece, ...(keepUnit ? {} : { workstationId: null }) } })
  }
}

/**
 * After the stages were changed one by one: the choice follows them (never taken up to a complete outsource). Not
 * once work has gone out: how it is made is fixed then, and a stage given to another job worker is a split of the
 * same order. The complete outsource's job worker and rate are kept, so nothing agreed is lost by the change.
 */
export async function syncMakeMode(tx: Prisma.TransactionClient, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { makeMode: true } })
  if (!mo.makeMode || (await howMadeBlock(tx, moId))) return
  const steps = await stagesOf(tx, moId)
  const now = makeModeOf(steps, mo.makeMode)
  if (now !== mo.makeMode) await tx.manufacturingOrder.update({ where: { id: moId }, data: { makeMode: now } })
  // The order's own outside processes follow the stages, so the form and the Job Work tab read what was set here.
  const rows: Array<{ operationId: string; jobWorkerId: string | null; rate: number | null }> = []
  if (now === 'SOME_OUTSIDE') {
    for (const s of steps) {
      if (s.execution !== 'OUTSOURCED' || rows.some((r) => r.operationId === s.operationId)) continue
      rows.push({ operationId: s.operationId, jobWorkerId: s.jobWorkerId ?? null, rate: s.ratePerPiece })
    }
  }
  await writeOutsideRows(tx, moId, rows)
}

/** What has gone out to a job worker on the order: once anything has, how it is made stays as it is. */
export async function howMadeBlock(db: Db, moId: string) {
  const [challan, order] = await Promise.all([
    // A challan still waiting for its value to be approved has not left yet.
    db.jobWorkChallan.findFirst({ where: { OR: [{ moId }, { order: { moId } }], status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] } }, select: { challanNumber: true } }),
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
