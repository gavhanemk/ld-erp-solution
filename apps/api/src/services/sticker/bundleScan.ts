import type { Prisma, PrismaClient, WipBucket } from '@prisma/client'
import { PLACE, TERMINAL } from '../wip.service'
import { resolveCode } from './resolve'

/*
 * A bundle scanned in a floor window (docs/16 R20–R22): which bundle it is,
 * and where every piece of it is now, so the window can add it when it is
 * where the window works, and refuse it, saying where it is, when it is not
 * (R21, E16). The window posts through the floor's own services; this only
 * reads.
 */

type Db = Prisma.TransactionClient | PrismaClient

export interface BundlePlace {
  stepId: string
  step: string
  vendorId: string | null
  vendor: string | null
  bucket: WipBucket
  qty: number
  /** Pieces by size, as they are now (a bundle can hold two sizes since a size change). */
  sizes: Array<{ sizeId: string | null; qty: number }>
  since: Date | null
}

/** "3 Dec", in the mill's time. */
const day = (d: Date | null) => (d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null)
const pcs = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'piece' : 'pieces'}`

/**
 * Where a bundle is, in one sentence (R21): "B004 is at Embroidery with
 * Ambika Embroidery, sent 3 Dec. It has not come back yet."
 */
export function whereWords(code: string, places: BundlePlace[], opts: { cancelled?: boolean } = {}): string {
  if (opts.cancelled) return `${code} is cancelled: its cut receipt was undone, so it cannot be sent.`
  const live = places.filter((p) => !TERMINAL.includes(p.bucket) && p.qty > 0).sort((a, b) => b.qty - a.qty)
  if (!live.length) {
    const packed = places.find((p) => p.bucket === 'PACKED' || p.bucket === 'PACKED_B')
    return packed ? `${code} is finished: it went into finished goods from ${packed.step}${packed.since ? ` on ${day(packed.since)}` : ''}.` : `${code} has nothing left on the floor.`
  }
  const one = (p: BundlePlace, first: boolean) => {
    const on = p.since ? day(p.since) : null
    const who = first ? code : ''
    if (p.vendorId && (p.bucket === 'WIP' || p.bucket === 'REWORK')) {
      return `${who} is at ${p.step} with ${p.vendor ?? 'an outside unit'}${on ? `, sent ${on}` : ''}. It has not come back yet.`.trim()
    }
    if (p.bucket === 'TRANSIT') return `${who} is on its way to ${p.step}${on ? `, sent ${on}` : ''}. It has not been received yet.`.trim()
    if (p.bucket === 'WIP') return `${who} is in hand at ${p.step}${on ? ` since ${on}` : ''}.`.trim()
    if (p.bucket === 'DONE') return `${who} is done at ${p.step}${on ? ` since ${on}` : ''}, waiting to be sent on.`.trim()
    return `${first ? `${code}: ` : ''}${pcs(p.qty)} ${PLACE[p.bucket]} ${p.step}${p.vendor ? ` (${p.vendor})` : ''}${on ? ` since ${on}` : ''}.`
  }
  const [main, ...rest] = live
  const also = rest.map((p) => `${pcs(p.qty)} ${PLACE[p.bucket]} ${p.step}${p.vendor ? ` (${p.vendor})` : ''}`)
  return `${one(main, true)}${also.length ? ` Also ${also.join('; ')}.` : ''}`
}

/** The bundle a scanned or typed code is, with every place that holds its pieces; null when no bundle has that code. */
/**
 * The bundles a short number fits (24 Dec 2026, the owner: "if someone types MO0001-B001 and more than one
 * bundle matches, show the matches and let them choose"): codes ending in what was typed, newest first; within
 * one order when the window says which. At most 20.
 */
export async function bundlesEndingWith(db: Db, input: string, moId?: string | null) {
  const typed = input.trim().toUpperCase().replace(/\s+/g, '')
  // A split bundle carries its letter (Step 8): MO0001-B012-A.
  if (!/^(?:[A-Z0-9]+-)?B\d{1,6}(?:-[A-Z]{1,3})?$/.test(typed)) return []
  const rows = await db.productionBundle.findMany({
    where: { code: { endsWith: `-${typed}`, mode: 'insensitive' }, ...(moId ? { moId } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { code: true, qty: true, mo: { select: { moNumber: true } }, moLine: { select: { color: true, style: { select: { code: true } } } }, size: { select: { code: true } } },
  })
  return rows.map((r) => ({ code: r.code, qty: r.qty, moNumber: r.mo.moNumber, style: r.moLine.style.code, color: r.moLine.color, size: r.size?.code ?? null }))
}

export async function bundleWhere(db: Db, input: string) {
  const r = resolveCode(input)
  if (!r.code) return null
  const b = await db.productionBundle.findFirst({
    where: { code: { equals: r.code, mode: 'insensitive' } },
    select: {
      id: true,
      code: true,
      qty: true,
      moId: true,
      moLineId: true,
      sizeId: true,
      size: { select: { code: true } },
      mo: { select: { moNumber: true, soId: true } },
      moLine: { select: { color: true, styleId: true, style: { select: { code: true } }, soLine: { select: { itemId: true } }, jobCard: { select: { id: true, jobCardNumber: true } } } },
      cuttingOrder: { select: { status: true } },
    },
  })
  if (!b) return null
  const rows = await db.wipEntry.groupBy({
    by: ['stepId', 'vendorId', 'bucket', 'sizeId'],
    where: { bundleId: b.id },
    _sum: { qty: true },
  })
  // When the pieces now at each place went there: its latest entry in.
  const ins = await db.wipEntry.groupBy({
    by: ['stepId', 'vendorId', 'bucket'],
    where: { bundleId: b.id, qty: { gt: 0 }, event: { reversedAt: null } },
    _max: { createdAt: true },
  })
  const [steps, vendors] = await Promise.all([
    db.mOStep.findMany({ where: { id: { in: [...new Set(rows.map((x) => x.stepId))] } }, select: { id: true, name: true } }),
    db.supplier.findMany({ where: { id: { in: [...new Set(rows.map((x) => x.vendorId).filter((v): v is string => !!v))] } }, select: { id: true, name: true } }),
  ])
  const stepName = new Map(steps.map((s) => [s.id, s.name]))
  const vendorName = new Map(vendors.map((v) => [v.id, v.name]))
  const key = (x: { stepId: string; vendorId: string | null; bucket: WipBucket }) => `${x.stepId}|${x.vendorId ?? ''}|${x.bucket}`
  const sinceOf = new Map(ins.map((x) => [key(x), x._max.createdAt]))
  const byPlace = new Map<string, BundlePlace>()
  for (const x of rows) {
    const q = x._sum.qty ?? 0
    if (!q) continue
    const k = key(x)
    const p = byPlace.get(k) ?? {
      stepId: x.stepId,
      step: stepName.get(x.stepId) ?? 'a step',
      vendorId: x.vendorId,
      vendor: x.vendorId ? (vendorName.get(x.vendorId) ?? 'an outside unit') : null,
      bucket: x.bucket,
      qty: 0,
      sizes: [],
      since: sinceOf.get(k) ?? null,
    }
    p.qty += q
    p.sizes.push({ sizeId: x.sizeId, qty: q })
    byPlace.set(k, p)
  }
  const places = [...byPlace.values()].filter((p) => p.qty !== 0)
  const cancelled = b.cuttingOrder.status === 'CANCELLED'
  return {
    id: b.id,
    code: b.code,
    qty: b.qty,
    moId: b.moId,
    moNumber: b.mo.moNumber,
    soId: b.mo.soId,
    moLineId: b.moLineId,
    styleId: b.moLine.styleId,
    color: b.moLine.color,
    style: b.moLine.style.code,
    /** The order line's own item, when it is for a sales order line. */
    itemId: b.moLine.soLine?.itemId ?? null,
    jobCard: b.moLine.jobCard,
    sizeId: b.sizeId,
    size: b.size?.code ?? null,
    places,
    /** Its cut receipt was undone: none of it can be sent (24 Dec 2026). */
    cancelled,
    where: whereWords(b.code, places, { cancelled }),
  }
}
