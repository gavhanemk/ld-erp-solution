import type { Prisma, PrismaClient } from '@prisma/client'

/*
 * What a contractor's own login may see and do (docs/16 R35–R38), enforced in
 * the API: a contractor user reaches only the addresses below, and on those
 * only the stickers they hold or that are on their way to them. Anything else
 * is refused with a plain message. Hiding buttons is not enough.
 *
 * Money never reaches them (R38): no address below returns a rate, a value or
 * a cost.
 */

type Db = Prisma.TransactionClient | PrismaClient

/** The addresses a contractor's login may call, and how. Anything else is the office's. */
const ALLOWED: Array<[method: string, path: RegExp]> = [
  ['GET', /^\/api\/auth\/me$/],
  ['GET', /^\/api\/my-work$/],
  ['GET', /^\/api\/scan\/[^/]+(\/lineage|\/story)?$/],
  // Their own rolls arriving: counted in only when the hand-over is to them (checked in the route).
  ['POST', /^\/api\/packages\/handovers\/[^/]+\/count-in$/],
  // Their own bundles (Phase 3): a transfer counted in, and work recorded, only at a step the
  // order names them on (checked in the route); and the loss reasons to say why pieces are damaged.
  ['POST', /^\/api\/production\/transfers\/[^/]+\/receive$/],
  ['POST', /^\/api\/production\/orders\/[^/]+\/steps\/[^/]+\/work$/],
  ['GET', /^\/api\/production\/loss-reasons$/],
  // Their own notifications, as every signed-in person has.
  ['GET', /^\/api\/notifications(\/.*)?$/],
  ['PATCH', /^\/api\/notifications(\/.*)?$/],
  ['POST', /^\/api\/notifications(\/.*)?$/],
]

/** Whether a contractor's login may call this address at all. */
export function contractorMayCall(method: string, originalUrl: string) {
  const path = originalUrl.split('?')[0].replace(/\/+$/, '')
  return ALLOWED.some(([m, re]) => m === method.toUpperCase() && re.test(path))
}

export const NOT_FOR_CONTRACTORS = 'This is for the office. Your login shows your own work: open My Work, or scan one of your stickers.'
export const NOT_YOURS = 'That sticker is not with you or on its way to you, so it is not shown here.'
export const NOT_YOUR_STEP = 'That work is at a step that is not yours, so it cannot be recorded on your login. Ask the floor supervisor.'

/**
 * Whether a contractor may open a sticker (R36): a roll they hold or that is
 * in transit to them; a bundle with pieces at, or on their way to, a step of
 * theirs. Garments, cartons, lays and documents are the office's.
 */
export async function contractorMaySee(db: Db, contractorId: string, sticker: { kind: string; id: string }) {
  if (sticker.kind === 'PACKAGE') {
    const p = await db.stockPackage.findUnique({
      where: { id: sticker.id },
      select: { status: true, holderKind: true, holderId: true, openHandover: { select: { toKind: true, toId: true } } },
    })
    if (!p || p.status !== 'ON_FLOOR') return false
    const holds = p.holderKind === 'CONTRACTOR' && p.holderId === contractorId
    const coming = p.openHandover?.toKind === 'CONTRACTOR' && p.openHandover.toId === contractorId
    return holds || coming
  }
  if (sticker.kind === 'BUNDLE') {
    const at = await db.wipEntry.groupBy({
      by: ['stepId'],
      // Pieces still there or on their way: not those packed or written off.
      where: { bundleId: sticker.id, step: { contractorId }, bucket: { notIn: ['SCRAPPED', 'PACKED', 'PACKED_B'] } },
      _sum: { qty: true },
    })
    return at.some((r) => (r._sum.qty ?? 0) > 0)
  }
  return false
}
