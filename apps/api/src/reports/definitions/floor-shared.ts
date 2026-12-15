import type { Prisma } from '@prisma/client'
import { getNumericPreference } from '../../lib/preferences'
import { CONFIRMED_SOURCES } from '../../services/sticker/floorCapture'

/*
 * What the floor reports share (docs/16 §9, Phase 6): how long each bundle
 * took at each stage, read off the floor ledger, and the setting that says
 * when a bundle has been held too long.
 */

const DAY = 86_400_000
export const days = (a: Date, b: Date) => Math.round(((b.getTime() - a.getTime()) / DAY) * 10) / 10

/** Days held before a sticker shows as old (Settings, docs/16 §11): the work-time norm where a process names none. */
export const oldAfterDays = () => getNumericPreference('stickerDaysHeldOld', 7)

/** Monday of the week a moment falls in, in the mill's time, as YYYY-MM-DD. */
export function weekOf(d: Date): string {
  const ist = new Date(d.getTime() + 5.5 * 3_600_000)
  const dow = (ist.getUTCDay() + 6) % 7
  const monday = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - dow))
  return monday.toISOString().slice(0, 10)
}

export interface StageTime {
  moId: string
  mo: string
  bundleId: string
  bundle: string
  stepId: string
  step: string
  unit: string | null
  /** Sent to the stage (in-house: onto its transfer card; outside: into the unit's hands). */
  sent: Date | null
  /** Counted in on our floor. */
  countedIn: Date | null
  /** Sent on from it, packed, or (outside) back from the unit. */
  done: Date | null
  transitDays: number | null
  workDays: number | null
  due: Date | null
  /** Where the due date came from: the job work order, the process's normal turnaround, or the days-held setting. */
  dueFrom: 'ORDER' | 'PROCESS' | 'SETTING' | null
  /** NO_DUE: at a unit whose job work order has no due date. */
  status: 'ON_TIME' | 'LATE' | 'OPEN' | 'OPEN_LATE' | 'NO_DUE'
  /** The contractors who recorded work on it there, confirmed (signed in or picked). */
  workedBy: string[]
}

/**
 * Each bundle's time at each stage it reached, for the orders active between
 * the dates: transit (sent → counted in) and work (counted in → sent on; at a
 * unit, sent → back). Late (owner, 12 Dec 2026): at an outside unit, against
 * its job work order's due date; on our floor, against the process's normal
 * turnaround, or the days-held setting when the process names none. Undone
 * entries are left out.
 */
export async function stageTimes(tx: Prisma.TransactionClient, opts: { from: Date; to: Date; q?: string; cap: number }): Promise<StageTime[]> {
  const norm = await oldAfterDays()
  const mos = await tx.manufacturingOrder.findMany({
    where: {
      wipEvents: { some: { createdAt: { gte: opts.from, lte: opts.to }, reversedAt: null } },
      ...(opts.q ? { OR: [{ moNumber: { contains: opts.q, mode: 'insensitive' } }, { bundles: { some: { code: { contains: opts.q, mode: 'insensitive' } } } }] } : {}),
    },
    take: 300,
    select: { id: true, moNumber: true },
  })
  if (!mos.length) return []
  const moName = new Map(mos.map((m) => [m.id, m.moNumber]))
  const entries = await tx.wipEntry.findMany({
    where: {
      moId: { in: mos.map((m) => m.id) },
      eventType: { in: ['DISPATCH', 'EXCESS', 'RECEIVE', 'PACK', 'VENDOR_RETURN', 'PROCESS'] },
      event: { reversedAt: null },
    },
    select: {
      moId: true,
      bundleId: true,
      stepId: true,
      bucket: true,
      qty: true,
      vendorId: true,
      eventType: true,
      createdAt: true,
      bundle: { select: { code: true } },
      step: { select: { name: true, operation: { select: { normalTurnaroundDays: true } } } },
      // eventDate: the work date, which for a paper card is the date written on it, not the day it was typed (docs/16 §22).
      event: { select: { eventDate: true, contractorSource: true, contractor: { select: { code: true, name: true } }, jobWorkOrder: { select: { expectedBy: true, vendor: { select: { name: true } } } } } },
    },
  })
  const pairs = new Map<string, { e: (typeof entries)[number]; sent: Date | null; countedIn: Date | null; done: Date | null; back: Date | null; unit: string | null; due: Date | null; by: Set<string> }>()
  const at = (e: (typeof entries)[number]) => {
    const k = `${e.bundleId}|${e.stepId}`
    let p = pairs.get(k)
    if (!p) pairs.set(k, (p = { e, sent: null, countedIn: null, done: null, back: null, unit: null, due: null, by: new Set() }))
    return p
  }
  const min = (a: Date | null, b: Date) => (!a || b < a ? b : a)
  const max = (a: Date | null, b: Date) => (!a || b > a ? b : a)
  for (const e of entries) {
    const p = at(e)
    if (e.qty > 0 && e.eventType === 'DISPATCH' && (e.bucket === 'TRANSIT' || (e.bucket === 'WIP' && e.vendorId))) {
      p.sent = min(p.sent, e.event.eventDate)
      if (e.vendorId) {
        p.unit = e.event.jobWorkOrder?.vendor.name ?? p.unit
        p.due = e.event.jobWorkOrder?.expectedBy ?? p.due
      }
    }
    if (e.qty > 0 && e.bucket === 'WIP' && (e.eventType === 'RECEIVE' || e.eventType === 'EXCESS')) p.countedIn = min(p.countedIn, e.event.eventDate)
    if (e.qty < 0 && (e.eventType === 'DISPATCH' || e.eventType === 'EXCESS' || e.eventType === 'PACK') && (e.bucket === 'DONE' || e.bucket === 'WIP')) p.done = max(p.done, e.event.eventDate)
    if (e.eventType === 'VENDOR_RETURN' && e.qty > 0) p.back = max(p.back, e.event.eventDate)
    if (e.eventType === 'PROCESS' && e.event.contractor && (CONFIRMED_SOURCES as readonly string[]).includes(e.event.contractorSource ?? '')) p.by.add(`${e.event.contractor.code} ${e.event.contractor.name}`)
  }
  const now = new Date()
  const out: StageTime[] = []
  for (const p of pairs.values()) {
    const start = p.unit ? p.sent : (p.countedIn ?? null)
    if (!start) continue
    const end = p.unit ? p.back : p.done
    const own = p.e.step.operation.normalTurnaroundDays
    const due = p.unit ? p.due : new Date(start.getTime() + (own ?? norm) * DAY)
    const finished = !!end
    if ((end ?? start) < opts.from || start > opts.to) continue
    const late = due ? (end ?? now) > due : false
    out.push({
      moId: p.e.moId,
      mo: moName.get(p.e.moId) ?? '',
      bundleId: p.e.bundleId,
      bundle: p.e.bundle.code,
      stepId: p.e.stepId,
      step: p.e.step.name,
      unit: p.unit,
      sent: p.sent,
      countedIn: p.countedIn,
      done: end,
      transitDays: !p.unit && p.sent && p.countedIn ? days(p.sent, p.countedIn) : null,
      workDays: days(start, end ?? now),
      due,
      dueFrom: p.unit ? (p.due ? 'ORDER' : null) : own != null ? 'PROCESS' : 'SETTING',
      status: p.unit && !p.due ? 'NO_DUE' : finished ? (late ? 'LATE' : 'ON_TIME') : late ? 'OPEN_LATE' : 'OPEN',
      workedBy: [...p.by],
    })
  }
  return out.sort((a, b) => a.mo.localeCompare(b.mo) || a.bundle.localeCompare(b.bundle) || (a.countedIn ?? a.sent ?? now).getTime() - (b.countedIn ?? b.sent ?? now).getTime()).slice(0, opts.cap)
}
