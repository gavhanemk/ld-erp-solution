import type { Prisma } from '@prisma/client'
import { BACK_REF, BY_COUNT_REF, SHORT_CLEARED_REF, UNUSED_REF, stickerLines } from './rollsBack.service'
import { PUT_BACK_REF } from '../sticker/putBack.service'

type Db = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const TOL = 0.0005

/**
 * A job work challan's return tracking, for its print (1 Jan 2027): what of each line and each sticker has come back,
 * come back short, gone on to another job worker, or is still with them — read from the receipts against it, never
 * kept as a count of its own, as the challan's own balance (stillOut) is.
 *
 *   Sent = Received + Short received + Sent on + Pending
 *
 * Short received is what was settled and did not come back — process loss, damaged, lost — and what came back less
 * than it went, held against the job worker (a whole roll back short). Pending is what is still with them.
 * Statuses in plain words: Sent (nothing back yet), Partially received, Received, Short received.
 */
export type TrackStatus = 'SENT' | 'PARTLY_RECEIVED' | 'RECEIVED' | 'SHORT_RECEIVED'

export interface ChallanTracking {
  status: TrackStatus
  receipts: Array<{ id: string; number: string; date: Date; theirChallanNo: string | null; theirChallanDate: Date | null; settlement: boolean }>
  onward: Array<{ number: string; date: Date }>
  lines: Array<{ lineId: string; sent: number; received: number; short: number; sentOn: number; pending: number; status: TrackStatus }>
  stickers: Array<{
    rollId: string
    sent: number
    received: number
    short: number
    pending: number
    status: TrackStatus
    /** Went on to another job worker on a later challan: its number. */
    sentOnTo: string | null
    /** The receipts that brought it back: ours, and the job worker's own challan on each. */
    receipts: string[]
    theirRefs: string[]
  }>
}

const statusOf = (x: { sent: number; pending: number; short: number }): TrackStatus =>
  x.pending >= x.sent - TOL ? 'SENT' : x.pending > TOL ? 'PARTLY_RECEIVED' : x.short > TOL ? 'SHORT_RECEIVED' : 'RECEIVED'

/** Null when nothing has come back or gone on yet: the challan prints as sent, with no return columns. */
export async function challanTracking(
  db: Db,
  challan: { id: string; lines: Array<{ id: string; qty: Prisma.Decimal | number | string; rolls: Array<{ id: string; packageId: string | null; qty: Prisma.Decimal | number | string }> }> },
): Promise<ChallanTracking | null> {
  const lineIds = challan.lines.map((l) => l.id)
  if (!lineIds.length) return null
  const [returns, onward] = await Promise.all([
    db.jobWorkReturn.findMany({
      where: { challanId: challan.id, cancelledAt: null },
      orderBy: [{ returnDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        returnNumber: true,
        receiveNumber: true,
        returnDate: true,
        theirChallanNo: true,
        theirChallanDate: true,
        settlement: true,
        lines: { select: { challanLineId: true, consumedQty: true, wastedQty: true, damagedQty: true, lostQty: true } },
      },
    }),
    db.jobWorkChallanSource.findMany({
      where: { parentLineId: { in: lineIds }, line: { challan: { status: { not: 'CANCELLED' } } } },
      select: { parentLineId: true, qty: true, line: { select: { challan: { select: { challanNumber: true, challanDate: true } } } } },
    }),
  ])
  if (!returns.length && !onward.length) return null

  // Whole rolls back short, held against the job worker: the balance rule's own figure, line by line.
  const held = await stickerLines(db, lineIds)

  const lines = challan.lines.map((l) => {
    const rows = returns.flatMap((r) => r.lines.filter((x) => x.challanLineId === l.id))
    const consumed = rows.reduce((t, x) => t + Number(x.consumedQty), 0)
    const loss = rows.reduce((t, x) => t + Number(x.wastedQty) + Number(x.damagedQty) + Number(x.lostQty), 0)
    const sentOn = onward.filter((o) => o.parentLineId === l.id).reduce((t, o) => t + Number(o.qty), 0)
    const sent = Number(l.qty)
    const outstanding = Math.max(0, sent - consumed - sentOn)
    const shortHeld = Math.min(outstanding, held.get(l.id)?.shortHeld ?? 0)
    const x = {
      lineId: l.id,
      sent: round3(sent),
      received: round3(Math.max(0, consumed - loss)),
      short: round3(loss + shortHeld),
      sentOn: round3(sentOn),
      pending: round3(outstanding - shortHeld),
    }
    return { ...x, status: statusOf(x) }
  })

  // Sticker by sticker: still with them (the sticker there now), short (lost there, or back less than it went), and
  // the receipts that touched it or a piece cut from it.
  const rolls = challan.lines.flatMap((l) => l.rolls.map((r) => ({ ...r, lineId: l.id })))
  const rootIds = rolls.map((r) => r.packageId).filter((x): x is string => !!x)
  const receiptIds = returns.map((r) => r.id)
  const pkgs = rootIds.length ? await db.stockPackage.findMany({ where: { OR: [{ id: { in: rootIds } }, { parentId: { in: rootIds } }] }, select: { id: true, parentId: true } }) : []
  const rootOf = new Map(pkgs.map((p) => [p.id, rootIds.includes(p.id) ? p.id : (p.parentId ?? p.id)]))
  const allIds = pkgs.map((p) => p.id)
  const [moves, handovers, later] = allIds.length
    ? await Promise.all([
        db.stockPackageMove.findMany({
          where: { packageId: { in: allIds }, referenceId: { in: receiptIds }, referenceType: { in: [BACK_REF, UNUSED_REF, PUT_BACK_REF.JOB_WORK_RETURN, BY_COUNT_REF] } },
          select: { packageId: true, type: true, qty: true, referenceId: true },
        }),
        db.packageHandover.findMany({
          where: { packageId: { in: allIds }, status: 'COUNTED', referenceType: { in: [BACK_REF, UNUSED_REF, SHORT_CLEARED_REF] }, referenceId: { in: receiptIds } },
          select: { packageId: true, referenceType: true, referenceId: true, shortQty: true, settledQty: true },
        }),
        // Sent again on a later challan that is not cancelled: gone on from this one.
        db.jobWorkChallanRoll.findMany({
          where: { packageId: { in: rootIds }, line: { challanId: { not: challan.id }, challan: { status: { not: 'CANCELLED' } } } },
          select: { packageId: true, line: { select: { challan: { select: { challanNumber: true, createdAt: true } } } } },
        }),
      ])
    : [[], [], []]
  const thisCreated = (await db.jobWorkChallan.findUnique({ where: { id: challan.id }, select: { createdAt: true } }))?.createdAt ?? new Date(0)
  const numberOf = new Map(returns.map((r) => [r.id, r.receiveNumber ?? r.returnNumber]))
  const theirOf = new Map(returns.map((r) => [r.id, r.theirChallanNo]))

  const stickers = rolls.map((r) => {
    const sent = Number(r.qty)
    if (!r.packageId) return { rollId: r.id, sent: round3(sent), received: 0, short: 0, pending: round3(sent), status: 'SENT' as TrackStatus, sentOnTo: null, receipts: [], theirRefs: [] }
    const mine = (id: string) => rootOf.get(id) === r.packageId
    const open = held.get(r.lineId)?.open.find((s) => s.id === r.packageId)
    const still = Math.min(sent, open?.qty ?? 0)
    const lost = moves.filter((m) => mine(m.packageId) && m.type === 'LOSS').reduce((t, m) => t - Number(m.qty), 0)
    const heldShort = handovers
      .filter((h) => mine(h.packageId))
      .reduce((t, h) => t + (h.referenceType === SHORT_CLEARED_REF ? -Number(h.settledQty) : Number(h.shortQty) - Number(h.settledQty)), 0)
    const short = Math.min(sent - still, Math.max(0, lost) + Math.max(0, heldShort))
    const onTo = later.find((x) => x.packageId === r.packageId && x.line.challan.createdAt > thisCreated)?.line.challan.challanNumber ?? null
    const touched = [...new Set([...moves.filter((m) => mine(m.packageId)).map((m) => m.referenceId!), ...handovers.filter((h) => mine(h.packageId)).map((h) => h.referenceId!)])]
      .filter((id) => numberOf.has(id))
      .sort((a, b) => receiptIds.indexOf(a) - receiptIds.indexOf(b))
    const x = { sent: round3(sent), pending: round3(still), short: round3(short), received: onTo && !touched.length ? 0 : round3(Math.max(0, sent - still - short)) }
    return {
      rollId: r.id,
      ...x,
      status: statusOf(x),
      sentOnTo: onTo && still <= TOL ? onTo : null,
      receipts: [...new Set(touched.map((id) => numberOf.get(id)!))],
      theirRefs: [...new Set(touched.map((id) => theirOf.get(id)).filter((v): v is string => !!v))],
    }
  })

  const total = lines.reduce((t, l) => ({ sent: t.sent + l.sent, pending: t.pending + l.pending, short: t.short + l.short }), { sent: 0, pending: 0, short: 0 })
  return {
    status: statusOf(total),
    receipts: returns.map((r) => ({ id: r.id, number: r.receiveNumber ?? r.returnNumber, date: r.returnDate, theirChallanNo: r.theirChallanNo, theirChallanDate: r.theirChallanDate, settlement: r.settlement })),
    onward: [...new Map(onward.map((o) => [o.line.challan.challanNumber, { number: o.line.challan.challanNumber, date: o.line.challan.challanDate }])).values()],
    lines,
    stickers,
  }
}
