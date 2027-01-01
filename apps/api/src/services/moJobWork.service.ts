import type { Prisma, PrismaClient } from '@prisma/client'
import { completeOutsourceCover, makeModeOf, MAKE_MODE_LABEL, planStages, type MakeMode } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { floorOrderFigures, orderLineFigures } from './jobWork/lineFigures.service'
import type { LineFigures } from './jobWork/figures'
import { moJobWorkPlan } from './moHowMade.service'
import { bomLabourPerPiece, routeForMo } from './moRoutePreview.service'

/**
 * An order's job work, as its Job Work tab shows it (job work design Part 2, 30 Dec 2026): one row per outside
 * process — or one for a complete outsource — and per job worker it went to (a split). It reads the job work orders
 * of the order, from the store and from the floor, and their figures as the Job Work Out hub counts them. It writes
 * nothing.
 */

type Db = PrismaClient | Prisma.TransactionClient

/** A quantity in its unit; one figure may be in several (metres sent, pieces back). */
export interface Qty {
  unit: string
  qty: number
}
export type JobWorkRowStatus = 'NOT_SENT' | 'SENT' | 'PART_BACK' | 'BACK' | 'SETTLED'

export interface MoJobWorkRow {
  key: string
  process: string
  stages: string[]
  jobWorker: { id: string; name: string } | null
  /** ₹ per piece agreed for this work (the order's complete outsource rate, or the stage's); null when not known. */
  rate: number | null
  orders: Array<{ id: string; orderNumber: string; source: 'STORE' | 'FLOOR'; status: string }>
  /** `from`: the store it left from, where Receive back's Into store starts (Part 4). */
  challans: Array<{ id: string; number: string; date: Date; from: { id: string; name: string } }>
  sent: Qty[]
  received: Qty[]
  toInspect: Qty[]
  accepted: Qty[]
  rejected: Qty[]
  returned: Qty[]
  pending: Qty[]
  short: Qty[]
  status: JobWorkRowStatus
  /** Receive back here (Part 4): the store order things come back on, while it is open. */
  receiveOrderId: string | null
  /** Receipts on its orders still waiting for QC, oldest first: Inspect opens them. */
  toInspectReceipts: Array<{ id: string; number: string }>
  /** Settle (Part 5): the order Settle opens on — its store order, else its floor one. */
  settleOrderId: string | null
  /** The Service Purchase Order the job worker's bill is booked against (Part 5). */
  servicePo: { id: string; poNumber: string; status: string } | null
}

const DONE = ['COMPLETED', 'CLOSED', 'SHORT_CLOSED']

function add(list: Qty[], unit: string, qty: number) {
  if (!qty) return
  const at = list.find((q) => q.unit === unit)
  if (at) at.qty = Math.round((at.qty + qty) * 1000) / 1000
  else list.push({ unit, qty: Math.round(qty * 1000) / 1000 })
}
const total = (list: Qty[]) => list.reduce((t, q) => t + q.qty, 0)

/** One stage of the order's route, where it is done and at what cost: the Job Work tab's route. */
export interface MoRouteStage {
  sequence: number
  /** The process, and the department it is worked in (whose materials it uses: the Job Work Out, Part 3). */
  operationId: string
  departmentId: string | null
  name: string
  kind: string
  isQc: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorker: { id: string; name: string } | null
  rate: number | null
  /** COMPLETE: part of the complete outsource · FINAL_QC: our Final QC · null otherwise. */
  role: 'COMPLETE' | 'FINAL_QC' | null
}

export async function moJobWork(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      makeMode: true,
      totalPlannedQty: true,
      outsourceRate: true,
      outsourceJobWorker: { select: { id: true, name: true } },
      steps: {
        orderBy: { sequence: 'asc' },
        select: {
          id: true,
          sequence: true,
          name: true,
          kind: true,
          isQcStep: true,
          operationId: true,
          execution: true,
          jobWorkerId: true,
          ratePerPiece: true,
          jobWorker: { select: { id: true, name: true } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const orders = await db.jobWorkOrder.findMany({
    where: { moId, status: { not: 'CANCELLED' } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      orderNumber: true,
      source: true,
      status: true,
      stepId: true,
      operationId: true,
      operation: { select: { name: true } },
      vendor: { select: { id: true, name: true } },
      servicePo: { select: { id: true, poNumber: true, status: true } },
      lines: { select: { id: true, inputItem: { select: { uom: { select: { symbol: true } } } }, outputItem: { select: { uom: { select: { symbol: true } } } } } },
      challans: { where: { status: { not: 'CANCELLED' } }, orderBy: { challanDate: 'asc' }, select: { id: true, challanNumber: true, challanDate: true, fromWarehouse: { select: { id: true, name: true } } } },
    },
  })
  const storeOrderIds = orders.filter((o) => o.source === 'STORE').map((o) => o.id)
  const [byLine, byFloorOrder, waitingQc] = await Promise.all([
    orderLineFigures(db, storeOrderIds),
    floorOrderFigures(db, { moId }),
    storeOrderIds.length
      ? db.jobWorkReturn.findMany({
          where: { cancelledAt: null, challan: { orderId: { in: storeOrderIds } }, lines: { some: { inspectionStatus: 'TO_INSPECT' } } },
          orderBy: [{ returnDate: 'asc' }, { returnNumber: 'asc' }],
          select: { id: true, returnNumber: true, challan: { select: { orderId: true } } },
        })
      : Promise.resolve([]),
  ])

  const mode: MakeMode = (mo.makeMode as MakeMode | null) ?? makeModeOf(mo.steps, null)
  const outside = mo.steps.filter((s) => s.execution === 'OUTSOURCED')
  // The groups: the complete outsource as one, else each outside stage.
  type Group = { key: string; process: string; stages: string[]; stepIds: Set<string>; operationIds: Set<string>; jobWorker: { id: string; name: string } | null; rate: number | null }
  const groups: Group[] =
    mode === 'COMPLETE_OUTSOURCE'
      ? [
          {
            key: 'complete',
            process: MAKE_MODE_LABEL.COMPLETE_OUTSOURCE,
            stages: outside.map((s) => s.name),
            stepIds: new Set(outside.map((s) => s.id)),
            operationIds: new Set(outside.map((s) => s.operationId)),
            jobWorker: mo.outsourceJobWorker ?? outside[0]?.jobWorker ?? null,
            rate: mo.outsourceRate == null ? null : Number(mo.outsourceRate),
          },
        ]
      : outside.map((s) => ({
          key: s.id,
          process: s.name,
          stages: [s.name],
          stepIds: new Set([s.id]),
          operationIds: new Set([s.operationId]),
          jobWorker: s.jobWorker,
          rate: s.ratePerPiece == null ? null : Number(s.ratePerPiece),
        }))
  const placed = new Map<Group, typeof orders>()
  for (const o of orders) {
    let g = groups.find((x) => (o.stepId ? x.stepIds.has(o.stepId) : false)) ?? groups.find((x) => !!o.operationId && x.operationIds.has(o.operationId))
    if (!g && mode === 'COMPLETE_OUTSOURCE' && o.source === 'STORE') g = groups[0]
    if (!g) {
      // Job work for this order that no outside stage names: its own row.
      g = { key: `order-${o.id}`, process: o.operation?.name ?? 'Job work', stages: [], stepIds: new Set(), operationIds: new Set(), jobWorker: o.vendor, rate: null }
      groups.push(g)
    }
    placed.set(g, [...(placed.get(g) ?? []), o])
  }

  const rows: MoJobWorkRow[] = []
  for (const g of groups) {
    const mine = placed.get(g) ?? []
    // One row per job worker the work went to; none yet, the stage's own job worker.
    const vendors = mine.length ? [...new Map(mine.map((o) => [o.vendor.id, o.vendor])).values()] : [g.jobWorker]
    for (const v of vendors) {
      const its = mine.filter((o) => o.vendor.id === v?.id)
      const row: MoJobWorkRow = {
        key: `${g.key}:${v?.id ?? 'none'}`,
        process: g.process,
        stages: g.stages,
        jobWorker: v ?? null,
        rate: g.rate,
        orders: its.map((o) => ({ id: o.id, orderNumber: o.orderNumber, source: o.source, status: o.status })),
        challans: its.flatMap((o) => o.challans.map((c) => ({ id: c.id, number: c.challanNumber, date: c.challanDate, from: c.fromWarehouse }))),
        sent: [],
        received: [],
        toInspect: [],
        accepted: [],
        rejected: [],
        returned: [],
        pending: [],
        short: [],
        status: 'NOT_SENT',
        receiveOrderId: its.find((o) => o.source === 'STORE' && !DONE.includes(o.status))?.id ?? null,
        toInspectReceipts: waitingQc.filter((w) => its.some((o) => o.id === w.challan.orderId)).map((w) => ({ id: w.id, number: w.returnNumber })),
        settleOrderId: (its.find((o) => o.source === 'STORE') ?? its[0])?.id ?? null,
        servicePo: its.find((o) => o.servicePo)?.servicePo ?? null,
      }
      const count = (f: LineFigures, input: string, output: string) => {
        add(row.sent, input, f.sent)
        add(row.received, output, f.received)
        add(row.toInspect, output, f.toInspect)
        add(row.accepted, output, f.passed + f.bGrade)
        add(row.rejected, output, f.rejected + f.damagedAtInspection)
        add(row.returned, input, f.unworked)
        add(row.pending, input, f.pending)
        add(row.short, output, f.short)
      }
      for (const o of its) {
        if (o.source === 'FLOOR') {
          const f = byFloorOrder.get(o.id)
          if (f) count(f, 'pcs', 'pcs')
          continue
        }
        for (const l of o.lines) {
          const f = byLine.get(l.id)
          if (f) count(f, l.inputItem.uom?.symbol ?? '', l.outputItem.uom?.symbol ?? '')
        }
      }
      const sent = total(row.sent)
      row.status =
        its.length && its.every((o) => DONE.includes(o.status))
          ? 'SETTLED'
          : sent <= 0
            ? 'NOT_SENT'
            : total(row.pending) <= 0
              ? 'BACK'
              : total(row.received) + total(row.returned) > 0
                ? 'PART_BACK'
                : 'SENT'
      rows.push(row)
    }
  }
  const { route, routing, from, labour } = await routeOf(db, moId, mode, mo)
  // Before the stages are loaded, the plan's outside processes are the rows still to send.
  if (!mo.steps.length && mode === 'SOME_OUTSIDE') {
    for (const st of route.filter((x) => x.execution === 'OUTSOURCED')) {
      if (rows.some((r) => r.process === st.name)) continue
      rows.push({ ...emptyRow(`plan-${st.sequence}`, st.name, st.jobWorker), rate: st.rate })
    }
  }
  return { mode, pieces: mo.totalPlannedQty ?? 0, rows, route, routing, routeFrom: from, labour, garments: mode === 'COMPLETE_OUTSOURCE' ? await garmentsBack(db, moId, mo.totalPlannedQty ?? 0) : null }
}

/** Garments back on a complete outsource (Part 4), in pieces: the tab's summary; the window has them by colour and size. */
async function garmentsBack(db: Db, moId: string, planned: number) {
  const s = await db.jobWorkPiecesLine.aggregate({
    where: { moId, jobWorkReturn: { cancelledAt: null } },
    _sum: { receivedQty: true, passedQty: true, bGradeQty: true, reworkQty: true, rejectedQty: true, damagedQty: true },
  })
  const atQc = await db.jobWorkPiecesLine.aggregate({ where: { moId, jobWorkReturn: { cancelledAt: null }, inspectionStatus: 'TO_INSPECT' }, _sum: { receivedQty: true } })
  const n = (x: number | null | undefined) => x ?? 0
  const received = n(s._sum.receivedQty)
  const rework = n(s._sum.reworkQty)
  return {
    planned,
    received,
    atQc: n(atQc._sum.receivedQty),
    passed: n(s._sum.passedQty) + n(s._sum.bGradeQty),
    rework,
    rejected: n(s._sum.rejectedQty) + n(s._sum.damagedQty),
    due: Math.max(0, planned - received + rework),
  }
}

const emptyRow = (key: string, process: string, jobWorker: { id: string; name: string } | null): MoJobWorkRow => ({
  key,
  process,
  stages: [process],
  jobWorker,
  rate: null,
  orders: [],
  challans: [],
  sent: [],
  received: [],
  toInspect: [],
  accepted: [],
  rejected: [],
  returned: [],
  pending: [],
  short: [],
  status: 'NOT_SENT',
  receiveOrderId: null,
  toInspectReceipts: [],
  settleOrderId: null,
  servicePo: null,
})

/** An order's route as planned now — where each stage is done, by whom, at what rate — for its Job Work Out (Part 3). */
export async function plannedRoute(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: { makeMode: true, outsourceRate: true, outsourceJobWorker: { select: { id: true, name: true } }, steps: { select: { sequence: true, kind: true, isQcStep: true, name: true, execution: true, jobWorkerId: true } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const mode: MakeMode = (mo.makeMode as MakeMode | null) ?? makeModeOf(mo.steps, null)
  return { mode, outsourceRate: mo.outsourceRate == null ? null : Number(mo.outsourceRate), outsourceJobWorker: mo.outsourceJobWorker, ...(await routeOf(db, moId, mode, mo)) }
}

/**
 * The order's route as the tab shows it: its own stages once loaded; before, the routing Set up stages will offer,
 * planned by How it's made — so the clerk sees what goes out and what stays on our floor from the day it is made.
 */
async function routeOf(
  db: Db,
  moId: string,
  mode: MakeMode,
  mo: { outsourceRate: Prisma.Decimal | null; outsourceJobWorker: { id: string; name: string } | null },
): Promise<{ route: MoRouteStage[]; routing: { id: string; code: string; name: string } | null; from: string | null; labour: number | null }> {
  const [preview, plan] = await Promise.all([routeForMo(db, moId), moJobWorkPlan(db, moId)])
  const labour = await bomLabourPerPiece(db, plan.bomId)
  const stages = preview.stages
  const planned =
    preview.from === 'ORDER'
      ? stages.map((s) => ({ execution: s.execution, jobWorkerId: s.jobWorkerId, ratePerPiece: s.ratePerPiece }))
      : planStages(
          stages.map((s) => ({ ...s, ratePerPiece: s.execution === 'OUTSOURCED' ? (s.ratePerPiece ?? s.jobWorkRate) : s.ratePerPiece })),
          { ...plan, mode: plan.mode ?? null },
        )
  const names = new Map<string, string>()
  for (const s of stages) if (s.jobWorkerId && s.jobWorkerName) names.set(s.jobWorkerId, s.jobWorkerName)
  for (const r of plan.rows) if (r.jobWorkerId && 'jobWorkerName' in r && r.jobWorkerName) names.set(r.jobWorkerId, r.jobWorkerName as string)
  if (plan.jobWorkerId && plan.jobWorkerName) names.set(plan.jobWorkerId, plan.jobWorkerName)
  if (mo.outsourceJobWorker) names.set(mo.outsourceJobWorker.id, mo.outsourceJobWorker.name)
  const cover = completeOutsourceCover(stages)
  const coverSet = new Set(cover.outside.map((s) => s.sequence))
  const route = stages.map((s, i): MoRouteStage => {
    const p = planned[i]
    const out = p.execution === 'OUTSOURCED'
    const complete = mode === 'COMPLETE_OUTSOURCE' && out && coverSet.has(s.sequence)
    return {
      sequence: s.sequence,
      operationId: s.operationId,
      departmentId: s.departmentId,
      name: s.name,
      kind: s.kind,
      isQc: s.isQcStep,
      execution: p.execution,
      jobWorker: out && p.jobWorkerId ? { id: p.jobWorkerId, name: names.get(p.jobWorkerId) ?? '' } : null,
      // The complete outsource is costed whole, at the order's rate; each stage of it has none of its own.
      rate: complete ? null : p.ratePerPiece,
      role: complete ? 'COMPLETE' : cover.finalQc?.sequence === s.sequence ? 'FINAL_QC' : null,
    }
  })
  return { route, routing: preview.routing, from: preview.from, labour }
}
