import type { Prisma, PrismaClient } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

type Db = Prisma.TransactionClient | PrismaClient

/** Whether this server knows a time zone by that name ("Asia/Kolkata"). */
export function isTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * Days as counted in one time zone: `day` is the date there ("2026-12-14"); `start` and `end` the
 * first and last instant of a date there.
 */
export function daysIn(tz: string) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
  // Minutes the zone is ahead of UTC at an instant: "GMT+05:30" is 330.
  const ahead = (at: Date) => {
    const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(zone.formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '')
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0
  }
  const start = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - ahead(new Date(`${ymd}T12:00:00Z`)) * 60_000)
  const next = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  return {
    timeZone: tz,
    day: (d: Date) => date.format(d),
    start,
    end: (ymd: string) => new Date(start(next(ymd)).getTime() - 1),
  }
}

export type FloorDays = ReturnType<typeof daysIn>

/**
 * The floor's days, in the company's time zone (Settings → Company; the owner, 14 Dec 2026): a paper
 * card's work date, late entries, the contractor day list. Never a zone from code: until it is set,
 * what counts days waits for it.
 */
export async function floorDays(db: Db): Promise<FloorDays> {
  const tz = (await db.company.findFirst({ select: { timeZone: true } }))?.timeZone?.trim()
  if (!tz || !isTimeZone(tz)) {
    throw new AppError('Set the company’s time zone in Settings → Company first: the floor’s days are counted in it.', 409, 'NO_TIME_ZONE')
  }
  return daysIn(tz)
}
