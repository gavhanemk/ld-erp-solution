import type { Prisma, PrismaClient } from '@prisma/client'
import { getNumericPreference } from '../../lib/preferences'
import { holderNames } from './custody.service'
import { PLACE, TERMINAL } from '../wip.service'
import { fieldsAt, readTemplate } from './captureFields'

/*
 * A contractor's home on a phone (docs/16 §8.3): what is on its way to them,
 * what they hold, and what they did today. Rolls come from the hand-overs,
 * bundles from the floor ledger at the steps the contractor is named on.
 * Nothing here carries a rate, a value or a cost (R38).
 */

type Db = Prisma.TransactionClient | PrismaClient

const DAY = 24 * 60 * 60 * 1000
/** The events that put pieces in somebody's hand at a step: who took them in holds them (floor.service's holders). */
const HELD_BY = ['RECEIVE', 'EXCESS', 'OPENING', 'SETTLE', 'JOB_WORK_IN'] as Prisma.EnumWipEventTypeFilter['in']
const daysSince = (d: Date | null | undefined) => (d ? Math.max(0, Math.floor((Date.now() - d.getTime()) / DAY)) : null)
/** Midnight today in the mill's time (IST), as a moment. */
function startOfTodayIst() {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
  ist.setUTCHours(0, 0, 0, 0)
  return new Date(ist.getTime() - 5.5 * 60 * 60 * 1000)
}

export async function myWork(db: Db, contractorId: string) {
  const [contractor, oldAfter] = await Promise.all([
    db.contractor.findUnique({ where: { id: contractorId }, select: { id: true, code: true, name: true } }),
    getNumericPreference('stickerDaysHeldOld', 7),
  ])
  const pkgSelect = {
    id: true,
    code: true,
    qty: true,
    lotNo: true,
    heldSince: true,
    item: { select: { name: true, uom: { select: { symbol: true } } } },
    heldForMo: { select: { id: true, moNumber: true } },
    openHandover: { select: { id: true, sentQty: true, sentAt: true, fromKind: true, fromId: true, toKind: true, toId: true } },
  } as const
  const [comingRolls, heldRolls] = await Promise.all([
    db.stockPackage.findMany({ where: { status: 'ON_FLOOR', openHandover: { toKind: 'CONTRACTOR', toId: contractorId } }, select: pkgSelect, orderBy: { code: 'asc' } }),
    db.stockPackage.findMany({ where: { status: 'ON_FLOOR', holderKind: 'CONTRACTOR', holderId: contractorId }, select: pkgSelect, orderBy: { code: 'asc' } }),
  ])
  const name = await holderNames(db as Prisma.TransactionClient, [
    ...comingRolls.map((p) => ({ kind: p.openHandover!.fromKind, id: p.openHandover!.fromId })),
    ...heldRolls.flatMap((p) => (p.openHandover ? [{ kind: p.openHandover.toKind, id: p.openHandover.toId }] : [])),
  ])

  // Bundles: pieces at, or on their way to, the steps this contractor is named on…
  const named = (
    await db.wipEntry.groupBy({
      by: ['bundleId', 'stepId', 'bucket'],
      where: { step: { contractorId }, bucket: { notIn: TERMINAL } },
      _sum: { qty: true },
      _max: { createdAt: true },
    })
  ).filter((r) => (r._sum.qty ?? 0) > 0)
  // …and pieces they took in themselves at any step, where the last hand they went into there was theirs (28 Dec 2026).
  const theirs = await db.wipEntry.findMany({
    where: { qty: { gt: 0 }, bucket: 'WIP', vendorId: null, event: { contractorId, reversedAt: null, type: { in: HELD_BY } } },
    select: { bundleId: true, stepId: true },
    distinct: ['bundleId', 'stepId'],
    take: 2000,
  })
  const keyOf = (r: { bundleId: string; stepId: string | null }) => `${r.bundleId}|${r.stepId}`
  let tookIn: typeof named = []
  if (theirs.length) {
    const last = await db.wipEntry.findMany({
      where: {
        bundleId: { in: [...new Set(theirs.map((r) => r.bundleId))] },
        stepId: { in: [...new Set(theirs.map((r) => r.stepId).filter((x): x is string => !!x))] },
        qty: { gt: 0 },
        bucket: 'WIP',
        vendorId: null,
        event: { reversedAt: null, type: { in: HELD_BY } },
      },
      orderBy: { createdAt: 'desc' },
      select: { bundleId: true, stepId: true, event: { select: { contractorId: true } } },
    })
    const holder = new Map<string, string | null>()
    for (const r of last) if (!holder.has(keyOf(r))) holder.set(keyOf(r), r.event.contractorId)
    const mine = new Set(theirs.map(keyOf).filter((k) => holder.get(k) === contractorId))
    if (mine.size) {
      tookIn = (
        await db.wipEntry.groupBy({
          by: ['bundleId', 'stepId', 'bucket'],
          where: { bundleId: { in: [...new Set(theirs.map((r) => r.bundleId))] }, vendorId: null, bucket: { notIn: TERMINAL } },
          _sum: { qty: true },
          _max: { createdAt: true },
        })
      ).filter((r) => (r._sum.qty ?? 0) > 0 && r.bucket !== 'TRANSIT' && mine.has(keyOf(r)))
    }
  }
  const seenPlace = new Set(named.map((r) => `${keyOf(r)}|${r.bucket}`))
  const places = [...named, ...tookIn.filter((r) => !seenPlace.has(`${keyOf(r)}|${r.bucket}`))]
  // Bundles on their way to them: the open transfer lines to those steps, each counted in on its own (S5).
  const comingLines = (
    await db.processTransferLine.findMany({
      // To a step they are named on, or given to them by name when sent (28 Dec 2026).
      where: { transfer: { status: { in: ['DISPATCHED', 'PARTLY_RECEIVED'] }, vendorId: null, OR: [{ toStep: { contractorId } }, { contractorId }] } },
      select: {
        id: true,
        bundleId: true,
        dispatchedQty: true,
        excessQty: true,
        receivedQty: true,
        shortQty: true,
        transfer: { select: { id: true, transferNumber: true, toStepId: true, dispatchDate: true } },
      },
      orderBy: { transfer: { dispatchDate: 'asc' } },
    })
  ).filter((l) => l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty > 0)
  const bundleIds = [...new Set([...places.map((r) => r.bundleId), ...comingLines.map((l) => l.bundleId)])]
  const stepIds = [...new Set([...places.map((r) => r.stepId), ...comingLines.map((l) => l.transfer.toStepId)])]
  const [bundles, steps] = await Promise.all([
    bundleIds.length
      ? db.productionBundle.findMany({
          where: { id: { in: bundleIds } },
          select: { id: true, code: true, size: { select: { code: true } }, moLine: { select: { color: true, style: { select: { code: true } } } }, mo: { select: { id: true, moNumber: true } } },
        })
      : [],
    stepIds.length
      ? db.mOStep.findMany({ where: { id: { in: stepIds } }, select: { id: true, name: true, kind: true, isQcStep: true, operation: { select: { captureFields: true } } } })
      : [],
  ])
  const bundleOf = new Map(bundles.map((b) => [b.id, b]))
  const stepById = new Map(steps.map((s) => [s.id, s]))
  const stepOf = new Map(steps.map((s) => [s.id, s.name]))
  const bundleRow = (r: (typeof places)[number]) => {
    const b = bundleOf.get(r.bundleId)!
    const held = daysSince(r._max.createdAt)
    const s = stepById.get(r.stepId)
    return {
      bundleId: b.id,
      code: b.code,
      pieces: r._sum.qty ?? 0,
      size: b.size?.code ?? null,
      style: b.moLine ? `${b.moLine.style.code} ${b.moLine.color}` : null,
      order: b.mo,
      stepId: r.stepId,
      step: stepOf.get(r.stepId) ?? '',
      bucket: r.bucket,
      /** A check: its work is passed or failed, not done or damaged. */
      check: !!s && (s.isQcStep || s.kind === 'QC'),
      /** What the step's process records when work is recorded (docs/16 R31). */
      fields: s ? fieldsAt(readTemplate(s.operation.captureFields), 'work') : [],
      where: `${PLACE[r.bucket]} ${stepOf.get(r.stepId) ?? ''}`.trim(),
      since: r._max.createdAt,
      days: held,
      old: held !== null && held > oldAfter,
      transferId: null as string | null,
      transferNumber: null as string | null,
      lineId: null as string | null,
    }
  }
  const comingRow = (l: (typeof comingLines)[number]) => {
    const b = bundleOf.get(l.bundleId)!
    return {
      ...bundleRow({ bundleId: l.bundleId, stepId: l.transfer.toStepId, bucket: 'TRANSIT', _sum: { qty: l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty }, _max: { createdAt: l.transfer.dispatchDate } }),
      code: b.code,
      days: null,
      old: false,
      transferId: l.transfer.id,
      transferNumber: l.transfer.transferNumber,
      lineId: l.id,
    }
  }

  // Their own floor events (R23): today's, and the last 30 days' as their completed work (28 Dec 2026, the owner).
  const today = startOfTodayIst()
  const events = await db.wipEvent.findMany({
    where: { contractorId, eventDate: { gte: new Date(today.getTime() - 29 * DAY) }, reversedAt: null, type: { not: 'REVERSAL' } },
    select: {
      id: true,
      type: true,
      eventDate: true,
      createdAt: true,
      scanned: true,
      contractorSource: true,
      step: { select: { name: true } },
      mo: { select: { id: true, moNumber: true } },
      transfer: { select: { transferNumber: true } },
      entries: { select: { qty: true } },
    },
    orderBy: [{ eventDate: 'desc' }, { createdAt: 'desc' }],
    take: 300,
  })

  const eventRow = (e: (typeof events)[number]) => ({
    id: e.id,
    type: e.type,
    at: e.eventDate,
    recordedAt: e.createdAt,
    step: e.step?.name ?? null,
    order: e.mo.moNumber,
    moId: e.mo.id,
    transferNumber: e.transfer?.transferNumber ?? null,
    pieces: e.entries.filter((x) => x.qty > 0).reduce((s, x) => s + x.qty, 0),
    scanned: e.scanned,
    // The step's planned contractor with nobody named: not confirmed by anybody (docs/16 R23).
    planned: e.contractorSource === 'PLANNED',
  })

  const rollRow = (p: (typeof heldRolls)[number], coming: boolean) => {
    const held = coming ? null : daysSince(p.heldSince)
    return {
      id: p.id,
      code: p.code,
      item: p.item.name,
      qty: Number(coming ? p.openHandover!.sentQty : p.qty),
      unit: p.item.uom?.symbol ?? '',
      lot: p.lotNo,
      order: p.heldForMo,
      handoverId: coming ? p.openHandover!.id : null,
      from: coming ? name({ kind: p.openHandover!.fromKind, id: p.openHandover!.fromId }) : null,
      sentAt: coming ? p.openHandover!.sentAt : null,
      // Handed on by them and not yet counted in by the next holder: still theirs (R5).
      onItsWayTo: !coming && p.openHandover ? name({ kind: p.openHandover.toKind, id: p.openHandover.toId }) : null,
      since: coming ? null : p.heldSince,
      days: held,
      old: held !== null && held > oldAfter,
    }
  }

  return {
    contractor,
    oldAfterDays: oldAfter,
    coming: {
      rolls: comingRolls.map((p) => rollRow(p, true)),
      bundles: comingLines.map(comingRow),
    },
    withMe: {
      rolls: heldRolls.map((p) => rollRow(p, false)),
      bundles: places.filter((r) => r.bucket !== 'TRANSIT').map(bundleRow),
    },
    doneToday: events.filter((e) => e.eventDate >= today).map(eventRow),
    /** The last 30 days, newest first: what they did, for tracking (28 Dec 2026). */
    done: events.map(eventRow),
  }
}
