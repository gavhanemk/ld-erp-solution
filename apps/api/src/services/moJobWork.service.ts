import type { Prisma, PrismaClient } from '@prisma/client'
import { makeModeOf, MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { floorOrderFigures, orderLineFigures } from './jobWork/lineFigures.service'
import type { LineFigures } from './jobWork/figures'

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
  orders: Array<{ id: string; orderNumber: string; source: 'STORE' | 'FLOOR'; status: string }>
  challans: Array<{ id: string; number: string; date: Date }>
  sent: Qty[]
  received: Qty[]
  toInspect: Qty[]
  accepted: Qty[]
  rejected: Qty[]
  returned: Qty[]
  pending: Qty[]
  short: Qty[]
  status: JobWorkRowStatus
}

const DONE = ['COMPLETED', 'CLOSED', 'SHORT_CLOSED']

function add(list: Qty[], unit: string, qty: number) {
  if (!qty) return
  const at = list.find((q) => q.unit === unit)
  if (at) at.qty = Math.round((at.qty + qty) * 1000) / 1000
  else list.push({ unit, qty: Math.round(qty * 1000) / 1000 })
}
const total = (list: Qty[]) => list.reduce((t, q) => t + q.qty, 0)

export async function moJobWork(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      makeMode: true,
      outsourceJobWorker: { select: { id: true, name: true } },
      steps: {
        orderBy: { sequence: 'asc' },
        select: { id: true, sequence: true, name: true, kind: true, isQcStep: true, operationId: true, execution: true, jobWorkerId: true, jobWorker: { select: { id: true, name: true } } },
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
      lines: { select: { id: true, inputItem: { select: { uom: { select: { symbol: true } } } }, outputItem: { select: { uom: { select: { symbol: true } } } } } },
      challans: { where: { status: { not: 'CANCELLED' } }, orderBy: { challanDate: 'asc' }, select: { id: true, challanNumber: true, challanDate: true } },
    },
  })
  const [byLine, byFloorOrder] = await Promise.all([
    orderLineFigures(db, orders.filter((o) => o.source === 'STORE').map((o) => o.id)),
    floorOrderFigures(db, { moId }),
  ])

  const mode: MakeMode = (mo.makeMode as MakeMode | null) ?? makeModeOf(mo.steps, null)
  const outside = mo.steps.filter((s) => s.execution === 'OUTSOURCED')
  // The groups: the complete outsource as one, else each outside stage.
  type Group = { key: string; process: string; stages: string[]; stepIds: Set<string>; operationIds: Set<string>; jobWorker: { id: string; name: string } | null }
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
          },
        ]
      : outside.map((s) => ({ key: s.id, process: s.name, stages: [s.name], stepIds: new Set([s.id]), operationIds: new Set([s.operationId]), jobWorker: s.jobWorker }))
  const placed = new Map<Group, typeof orders>()
  for (const o of orders) {
    let g = groups.find((x) => (o.stepId ? x.stepIds.has(o.stepId) : false)) ?? groups.find((x) => !!o.operationId && x.operationIds.has(o.operationId))
    if (!g && mode === 'COMPLETE_OUTSOURCE' && o.source === 'STORE') g = groups[0]
    if (!g) {
      // Job work for this order that no outside stage names: its own row.
      g = { key: `order-${o.id}`, process: o.operation?.name ?? 'Job work', stages: [], stepIds: new Set(), operationIds: new Set(), jobWorker: o.vendor }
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
        orders: its.map((o) => ({ id: o.id, orderNumber: o.orderNumber, source: o.source, status: o.status })),
        challans: its.flatMap((o) => o.challans.map((c) => ({ id: c.id, number: c.challanNumber, date: c.challanDate }))),
        sent: [],
        received: [],
        toInspect: [],
        accepted: [],
        rejected: [],
        returned: [],
        pending: [],
        short: [],
        status: 'NOT_SENT',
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
  return { mode, rows }
}
