import type { Prisma, PrismaClient } from '@prisma/client'
import { challanLineFigures, floorOrderFigures, orderLineFigures } from './lineFigures.service'
import { jobWorkThresholds } from './thresholds'

/**
 * Job work alerts (docs/15 §17; spec §9 and R19): worked out from the same
 * figures as the reports, whenever asked — the hub shows them — and sent once
 * a day as bell notifications to the store and production managers.
 *
 *   due tomorrow · overdue · out past each ageing band · near the GST
 *   return-by date · inspection waiting · received and not billed · MSME
 *   payment due within 3 days
 */

type Db = PrismaClient | Prisma.TransactionClient

export type JobWorkAlert = {
  /** Stable for the day: one notification per alert per user per day. */
  key: string
  tone: 'bad' | 'warn'
  title: string
  message: string
  count: number
  /** Where to look: a report tab, or the hub. */
  href: string
}

/** The roles the bell notifications go to (spec §9). */
export const ALERT_ROLES = ['Store Manager', 'Production Manager']

const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const LIVE = ['RELEASED', 'IN_PROGRESS', 'OPEN', 'COMPLETED'] as const
const REPORT = '/reports/job-work-reconciliation?section='

export async function jobWorkAlerts(db: Db, now = new Date()): Promise<JobWorkAlert[]> {
  const t = await jobWorkThresholds()
  const today = day(now)
  const tomorrow = day(new Date(now.getTime() + 86_400_000))
  const out: JobWorkAlert[] = []
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

  // Orders: due tomorrow, and overdue — with something still out.
  const orders = await db.jobWorkOrder.findMany({
    where: { status: { in: [...LIVE] }, expectedBy: { not: null } },
    select: { id: true, orderNumber: true, source: true, expectedBy: true, lines: { select: { id: true } } },
  })
  const storeFig = await orderLineFigures(db, orders.filter((o) => o.source === 'STORE').map((o) => o.id), now)
  const floorFig = await floorOrderFigures(db, { id: { in: orders.filter((o) => o.source === 'FLOOR').map((o) => o.id) } }, now)
  const pendingOf = (o: (typeof orders)[number]) => (o.source === 'FLOOR' ? (floorFig.get(o.id)?.pending ?? 0) : o.lines.reduce((s, l) => s + (storeFig.get(l.id)?.pending ?? 0), 0))
  const out_ = orders.filter((o) => pendingOf(o) > 0.0005)
  const dueTomorrow = out_.filter((o) => day(o.expectedBy!) === tomorrow)
  const overdue = out_.filter((o) => day(o.expectedBy!) < today)
  if (dueTomorrow.length)
    out.push({ key: 'due-tomorrow', tone: 'warn', title: 'Job work due back tomorrow', message: `${plural(dueTomorrow.length, 'order')} due back tomorrow: ${dueTomorrow.slice(0, 5).map((o) => o.orderNumber).join(', ')}${dueTomorrow.length > 5 ? '…' : ''}.`, count: dueTomorrow.length, href: `${REPORT}orders` })
  if (overdue.length)
    out.push({ key: 'overdue', tone: 'bad', title: 'Job work overdue', message: `${plural(overdue.length, 'order')} past the due back date with goods still out: ${overdue.slice(0, 5).map((o) => o.orderNumber).join(', ')}${overdue.length > 5 ? '…' : ''}.`, count: overdue.length, href: `${REPORT}orders` })

  // Challan lines out: past each ageing band, and near (or past) the GST return-by date.
  const lines = (await challanLineFigures(db, {}, now)).filter((l) => l.figures.pending > 0.0005)
  const [a1, a2, a3] = t.ageing
  for (const [band, next] of [
    [a3, null],
    [a2, a3],
    [a1, a2],
  ] as Array<[number, number | null]>) {
    const n = lines.filter((l) => (l.figures.daysOut ?? 0) > band && (next == null || (l.figures.daysOut ?? 0) <= next)).length
    if (n) out.push({ key: `ageing-${band}`, tone: band === a1 ? 'warn' : 'bad', title: `Job work out over ${band} days`, message: `${plural(n, 'challan line')} out at job workers for over ${band} days${next ? ` (up to ${next})` : ''}.`, count: n, href: `${REPORT}job-workers` })
  }
  const gstNear = lines.filter((l) => l.figures.returnBy && Math.floor((l.figures.returnBy.getTime() - now.getTime()) / 86_400_000) <= t.gstWarnDays)
  if (gstNear.length) {
    const past = gstNear.filter((l) => l.figures.returnBy! < now).length
    out.push({ key: 'gst-near', tone: past ? 'bad' : 'warn', title: 'Job work near the GST return-by date', message: `${plural(gstNear.length, 'challan line')} within ${t.gstWarnDays} days of the GST return-by date${past ? `, ${past} already past it (deemed supply)` : ''}.`, count: gstNear.length, href: `${REPORT}gst` })
  }

  // Inspection waiting too long.
  const waitSince = new Date(now.getTime() - t.inspectWaitDays * 86_400_000)
  const waiting = await db.jobWorkReturnLine.count({ where: { inspectionStatus: 'TO_INSPECT', jobWorkReturn: { cancelledAt: null, returnDate: { lt: waitSince } } } })
  if (waiting) out.push({ key: 'inspect-waiting', tone: 'warn', title: 'Job work waiting for inspection', message: `${plural(waiting, 'receipt line')} waiting for inspection for more than ${t.inspectWaitDays} days.`, count: waiting, href: '/inventory/job-work?view=inspect' })

  // Received and not billed for too long.
  const unbilledSince = new Date(now.getTime() - t.unbilledDays * 86_400_000)
  const charges = await db.jobWorkCharge.findMany({
    where: { waived: false, rate: { not: null }, chargeDate: { lt: unbilledSince } },
    select: { qty: true, jobWorkerId: true, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true } } },
  })
  const unbilled = charges.filter((c) => Number(c.qty) - c.billings.reduce((s, b) => s + Number(b.qty), 0) > 0.0005)
  if (unbilled.length) {
    const workers = new Set(unbilled.map((c) => c.jobWorkerId)).size
    out.push({ key: 'unbilled', tone: 'warn', title: 'Job work received and not billed', message: `${plural(unbilled.length, 'charge')} of ${plural(workers, 'job worker')} unbilled for more than ${t.unbilledDays} days: ask them for their bill.`, count: unbilled.length, href: `${REPORT}charges` })
  }

  // MSME payments due within 3 days (or late).
  const msme = await db.purchaseInvoice.findMany({
    where: { status: { not: 'CANCELLED' }, balanceAmount: { gt: 0 }, supplier: { isMsme: true }, jobWorkChargeBillings: { some: {} }, dueDate: { lte: new Date(now.getTime() + 3 * 86_400_000) } },
    select: { billNumber: true, dueDate: true },
  })
  if (msme.length) {
    const late = msme.filter((b) => b.dueDate && day(b.dueDate) < today).length
    out.push({ key: 'msme-due', tone: late ? 'bad' : 'warn', title: 'MSME job work payment due', message: `${plural(msme.length, 'job work bill')} of micro or small job workers due within 3 days${late ? `, ${late} already late` : ''}: ${msme.slice(0, 5).map((b) => b.billNumber).join(', ')}.`, count: msme.length, href: `${REPORT}msme` })
  }
  return out
}

/**
 * Sends today's alerts to the store and production managers' bells — each
 * alert once a day per person (a new day, or a changed count, sends it again).
 */
export async function notifyJobWorkAlerts(db: Db, now = new Date()) {
  const alerts = await jobWorkAlerts(db, now)
  if (!alerts.length) return { alerts: 0, sent: 0 }
  const users = await db.user.findMany({ where: { role: { name: { in: ALERT_ROLES } }, status: 'ACTIVE' }, select: { id: true } })
  if (!users.length) return { alerts: alerts.length, sent: 0 }
  const today = day(now)
  const since = new Date(`${today}T00:00:00+05:30`)
  const already = await db.notification.findMany({
    where: { type: 'JOB_WORK_ALERT', userId: { in: users.map((u) => u.id) }, createdAt: { gte: since } },
    select: { userId: true, metadata: true },
  })
  const sentKey = new Set(already.map((n) => `${n.userId}|${(n.metadata as { key?: string; count?: number } | null)?.key}|${(n.metadata as { count?: number } | null)?.count}`))
  const data = users.flatMap((u) =>
    alerts
      .filter((a) => !sentKey.has(`${u.id}|${a.key}|${a.count}`))
      .map((a) => ({ userId: u.id, channel: 'IN_APP' as const, type: 'JOB_WORK_ALERT', title: a.title, message: a.message, metadata: { key: a.key, count: a.count, href: a.href, day: today } })),
  )
  if (data.length) await db.notification.createMany({ data })
  return { alerts: alerts.length, sent: data.length }
}

/**
 * The daily send, while the API runs: two minutes after it starts, then every
 * six hours (each alert still reaches a person once a day). Off with
 * JOB_WORK_ALERTS=off. A host that sleeps or runs no timers calls
 * POST /api/inventory/job-work/orders/alerts/notify from its own scheduler instead.
 */
export function startJobWorkAlerts(db: PrismaClient, log: { info: (m: string) => void; warn: (m: string) => void }) {
  if (process.env.JOB_WORK_ALERTS === 'off') return
  const run = async () => {
    try {
      const r = await notifyJobWorkAlerts(db)
      if (r.sent) log.info(`Job work alerts: ${r.alerts} alerts, ${r.sent} notifications sent`)
    } catch (err) {
      log.warn(`Job work alerts could not be sent — ${(err as Error).message}`)
    }
  }
  setTimeout(run, 2 * 60_000).unref()
  setInterval(run, 6 * 3600_000).unref()
}
