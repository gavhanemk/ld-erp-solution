import type { Prisma, PrismaClient } from '@prisma/client'
import { bundleTail } from '@ld-erp/shared'
import { PLACE, TERMINAL } from '../wip.service'
import { CONFIRM_WORDS, type ConfirmHow } from './confirm.service'
import { CONTRACTOR_SELECT, manualWhy } from './floorCapture'
import { replaceable } from './replaceCut.service'
import { bundleMovesOf } from '../sizeChanges.service'

/*
 * The bundle page, on a phone (Step 1 of the after-cutting work, 24 Dec 2026; gaps G10, G18): for every place that
 * holds its pieces — who has them (the contractor actually named, never only the one planned), since when, the due
 * date or "Out for N days", and days late; its lot and rolls; its sticker; and the pieces rejected (Repair and
 * Replace come with Step 6). A bundle mixed in a wash lot says which bundles it was re-bundled into. Reads only.
 */

type Db = Prisma.TransactionClient | PrismaClient

export interface BundlePlaceView {
  qty: number
  /** "on the way to Fusing", "in hand at Stitching", "done at Cutting", "rejected at Final QC". */
  place: string
  step: string
  bucket: string
  /** Who has them: the outside unit, or the contractor named when they were sent or counted in. */
  holder: string | null
  /** The card or challan they went on. */
  card: string | null
  since: Date | null
  /** Whole days since then, counted in Indian time. */
  days: number | null
  /** Away from our floor (on the way, or at an outside unit): "Out for N days", or late past its due date. */
  away: boolean
  due: Date | null
  daysLate: number | null
}

export interface BundlePage {
  places: BundlePlaceView[]
  lot: string | null
  rolls: string[]
  /** Rejected pieces where they wait, and the stages said to have caused them (Step 5). */
  rejected: Array<{ qty: number; step: string; stepId: string; causedAt: string[]; causedAtIds: string[] }>
  /** The bundle itself, for Repair and Replace (Step 6). */
  id: string
  /** For Repair and Replace (Step 6): the bundle's work card and its order's cutting stage. */
  card: { jobCardId: string | null; cuttingStepId: string | null }
  /** Cut again for its rejected pieces: still with the cutter, or received as new bundles. */
  replacement: { left: number; cutting: Array<{ cutOrderNumber: string; qty: number }>; bundles: Array<{ code: string; qty: number }> }
  /** This bundle was cut to replace another's rejected pieces. */
  replaces: string | null
  /** Split from another bundle (Step 8): that bundle; and the bundles split from this one. */
  splitFrom: string | null
  splitInto: Array<{ code: string; qty: number }>
  /** why: the reason, when it was confirmed without a scan (26 Dec 2026). */
  sticker: { how: ConfirmHow | null; words: string; why: string | null; at: Date | null; by: string | null; printCount: number; lastPrintedAt: Date | null }
  /** Re-bundled in a wash lot: the bundles its pieces went into. */
  rebundledInto: Array<{ code: string; lot: string }>
  /** Packed (Step 7): the carton each part went into, or the receipt when it went into stock without one. */
  packed: BundlePacked[]
  /**
   * Cut against now (26 Dec 2026, the owner): the pieces it was cut with — never changed — and those it holds on the
   * floor now, with the pieces size changes moved out of it into other bundles, or into it from others.
   */
  pieces: { cut: number; now: number; out: BundleSizeMove[]; in: BundleSizeMove[] }
}

/** Pieces a size change moved between this bundle and another: the other bundle, its size, how many, where. */
export interface BundleSizeMove {
  code: string
  size: string
  qty: number
  step: string
}

export interface BundlePacked {
  qty: number
  grade: 'A' | 'B'
  carton: string | null
  receipt: string
  on: Date
}

const n = (v: unknown) => Number(v ?? 0)
const IST = 5.5 * 3600 * 1000
/** Whole days between two moments, by the Indian calendar date. */
const daysBetween = (from: Date, to: Date) => Math.floor((Date.UTC(...ymd(to)) - Date.UTC(...ymd(from))) / 86_400_000)
function ymd(d: Date): [number, number, number] {
  const x = new Date(d.getTime() + IST)
  return [x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()]
}

export async function bundlePage(db: Db, bundleId: string, now = new Date()): Promise<BundlePage> {
  const b = await db.productionBundle.findUniqueOrThrow({
    where: { id: bundleId },
    select: { id: true, code: true, qty: true, moId: true, moLineId: true, replacesId: true, splitAtStepId: true, parent: { select: { code: true } }, printCount: true, lastPrintedAt: true, confirmedAt: true, confirmedHow: true, confirmedById: true, cuttingOrder: { select: { cutOrderNumber: true, lotNo: true } } },
  })
  const rows = await db.wipEntry.groupBy({ by: ['stepId', 'vendorId', 'bucket'], where: { bundleId }, _sum: { qty: true } })
  const live = rows.filter((x) => n(x._sum.qty) > 0 && !TERMINAL.includes(x.bucket)).sort((a, z) => n(z._sum.qty) - n(a._sum.qty))
  const stepIds = [...new Set(rows.map((x) => x.stepId))]
  const steps = new Map((await db.mOStep.findMany({ where: { id: { in: stepIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]))
  const vendorIds = [...new Set(live.map((x) => x.vendorId).filter((v): v is string => !!v))]
  const vendors = new Map((await db.supplier.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]))

  const places: BundlePlaceView[] = []
  for (const x of live) {
    // The latest entry that put pieces in this place: when, on which card, and who was named.
    const into = await db.wipEntry.findFirst({
      where: { bundleId, stepId: x.stepId, bucket: x.bucket, vendorId: x.vendorId, qty: { gt: 0 }, event: { reversedAt: null } },
      orderBy: { event: { eventDate: 'desc' } },
      select: {
        event: {
          select: {
            type: true,
            eventDate: true,
            ...CONTRACTOR_SELECT,
            transfer: { select: { transferNumber: true, expectedBackOn: true, contractor: { select: { id: true, name: true } }, toStep: { select: { contractorId: true } } } },
            jobWorkOrder: { select: { orderNumber: true } },
          },
        },
      },
    })
    const ev = into?.event
    const holder = x.vendorId ? (vendors.get(x.vendorId) ?? 'an outside unit') : namedHolder(ev ?? null)
    const away = x.bucket === 'TRANSIT' || (!!x.vendorId && (x.bucket === 'WIP' || x.bucket === 'REWORK'))
    const due = ev?.transfer?.expectedBackOn ?? null
    const since = ev?.eventDate ?? null
    const late = due ? daysBetween(due, now) : null
    places.push({
      qty: n(x._sum.qty),
      place: `${PLACE[x.bucket]} ${steps.get(x.stepId) ?? 'a step'}`,
      step: steps.get(x.stepId) ?? 'a step',
      bucket: x.bucket,
      holder,
      card: ev?.transfer?.transferNumber ?? ev?.jobWorkOrder?.orderNumber ?? null,
      since,
      days: since ? daysBetween(since, now) : null,
      away,
      due,
      daysLate: away && late != null && late > 0 ? late : null,
    })
  }

  // The rolls its lay was cut from, as the lay recorded them.
  const rolls = (
    await db.traceLink.findMany({
      where: { parentKind: 'PACKAGE', childKind: 'LAY', childCode: b.cuttingOrder.cutOrderNumber, reversedAt: null },
      select: { parentCode: true },
      orderBy: { parentCode: 'asc' },
      distinct: ['parentCode'],
    })
  ).map((r) => r.parentCode)

  const causes = await db.wipEntry.findMany({ where: { bundleId: b.id, bucket: 'REJECTED', qty: { gt: 0 }, causedAtStepId: { not: null }, event: { reversedAt: null } }, select: { stepId: true, causedAtStepId: true } })
  const rejected = rows
    .filter((x) => x.bucket === 'REJECTED' && n(x._sum.qty) > 0)
    .map((x) => ({
      qty: n(x._sum.qty),
      step: steps.get(x.stepId) ?? 'a step',
      stepId: x.stepId,
      causedAt: [...new Set(causes.filter((c) => c.stepId === x.stepId).map((c) => steps.get(c.causedAtStepId!) ?? ''))].filter(Boolean),
      causedAtIds: [...new Set(causes.filter((c) => c.stepId === x.stepId).map((c) => c.causedAtStepId!))],
    }))
  // Repair and Replace (Step 6): the work card and the cutting stage they open, and what is being cut again for it.
  const [jobCard, cuttingStep, again, madeAgain, original, replaceLeft] = await Promise.all([
    db.jobCard.findFirst({ where: { moLineId: b.moLineId }, select: { id: true } }),
    db.mOStep.findFirst({ where: { moId: b.moId, kind: 'CUTTING' }, select: { id: true } }),
    db.cuttingOrder.findMany({ where: { replacesBundleId: b.id, receiptOfId: null, status: 'IN_PROGRESS' }, select: { cutOrderNumber: true, replacesQty: true } }),
    db.productionBundle.findMany({ where: { replacesId: b.id }, select: { code: true, qty: true }, orderBy: { bundleNo: 'asc' } }),
    b.replacesId ? db.productionBundle.findUnique({ where: { id: b.replacesId }, select: { code: true } }) : null,
    replaceable(db as Prisma.TransactionClient, b.id),
  ])

  // Mixed in a wash lot: the bundles its pieces were re-bundled into.
  const lots = await db.wipEntry.findMany({
    where: { bundleId, qty: { lt: 0 }, event: { washLotId: { not: null }, reversedAt: null } },
    select: { event: { select: { washLot: { select: { code: true, bundles: { select: { code: true }, orderBy: { bundleNo: 'asc' } } } } } } },
  })
  const rebundledInto = [
    ...new Map(
      lots.flatMap((l) => (l.event.washLot?.bundles ?? []).filter((x) => x.code !== b.code).map((x) => [x.code, { code: x.code, lot: l.event.washLot!.code }] as const)),
    ).values(),
  ]

  // Packed (Step 7): read from the packing's own entries, as Pack cartons names a bundle's cartons; an undone carton
  // has its entries reversed and its receipt cancelled, so it is not named.
  const packs = await db.wipEntry.findMany({
    where: { bundleId, bucket: { in: ['PACKED', 'PACKED_B'] }, qty: { gt: 0 }, event: { type: 'PACK', reversedAt: null, fgReceipt: { cancelledAt: null } } },
    select: { qty: true, bucket: true, event: { select: { eventDate: true, fgReceipt: { select: { fgrNumber: true, fgCarton: { select: { code: true } } } } } } },
    orderBy: { event: { eventDate: 'asc' } },
  })
  const packed = new Map<string, BundlePacked>()
  for (const p of packs) {
    const r = p.event.fgReceipt
    if (!r) continue
    const grade = p.bucket === 'PACKED_B' ? 'B' : 'A'
    const k = `${r.fgrNumber}|${grade}`
    const was = packed.get(k)
    if (was) was.qty += n(p.qty)
    else packed.set(k, { qty: n(p.qty), grade, carton: r.fgCarton?.code ?? null, receipt: r.fgrNumber, on: p.event.eventDate })
  }

  // Size changes that moved pieces out of it into another bundle, or into it from another (since 26 Dec 2026).
  const moves = await bundleMovesOf(db, { moId: b.moId, moLineId: b.moLineId })
  const sizeOut = moves.filter((m) => m.fromBundle.id === b.id).map((m) => ({ code: m.into.code, size: m.toSize.code, qty: m.qty, step: m.step.name }))
  const sizeIn = moves.filter((m) => m.into.id === b.id).map((m) => ({ code: m.fromBundle.code, size: m.fromSize.code, qty: m.qty, step: m.step.name }))
  const onFloor = live.reduce((s, x) => s + n(x._sum.qty), 0)

  const how = (b.confirmedHow as ConfirmHow | null) ?? null
  const by = b.confirmedById ? ((await db.user.findUnique({ where: { id: b.confirmedById }, select: { name: true } }))?.name ?? null) : null
  // Confirmed without a scan: the reason given, from the bundle's history (on Confirm stickers), or the entry it came in on.
  const why =
    how === 'MANUAL'
      ? (((await db.auditLog.findFirst({ where: { entityType: 'ProductionBundle', entityId: b.id, after: { path: ['how'], equals: 'MANUAL' } }, orderBy: { createdAt: 'desc' }, select: { after: true } }))?.after as { why?: string } | null)?.why ??
        (await manualWhyOnEntries(db, b.id)))
      : null
  return {
    id: b.id,
    places,
    lot: b.cuttingOrder.lotNo,
    rolls,
    rejected,
    card: { jobCardId: jobCard?.id ?? null, cuttingStepId: cuttingStep?.id ?? null },
    replacement: { left: replaceLeft.left, cutting: again.map((c) => ({ cutOrderNumber: c.cutOrderNumber, qty: c.replacesQty ?? 0 })), bundles: madeAgain },
    replaces: original?.code ?? null,
    splitFrom: b.splitAtStepId ? (b.parent?.code ?? null) : null,
    splitInto: await db.productionBundle.findMany({ where: { parentId: b.id, splitAtStepId: { not: null } }, select: { code: true, qty: true }, orderBy: { bundleNo: 'asc' } }),
    sticker: {
      how: b.confirmedAt ? (how ?? 'SCANNED') : null,
      words: b.confirmedAt ? CONFIRM_WORDS[how ?? 'SCANNED'] : 'Not confirmed yet: scan the sticker before the bundle is sent',
      why,
      at: b.confirmedAt,
      by,
      printCount: b.printCount,
      lastPrintedAt: b.lastPrintedAt,
    },
    rebundledInto,
    packed: [...packed.values()],
    pieces: { cut: b.qty, now: onFloor, out: sizeOut, in: sizeIn },
  }
}

/** The reason a bundle was added without scanning on the floor entry that confirmed it (a send), if any. */
async function manualWhyOnEntries(db: Db, bundleId: string): Promise<string | null> {
  const evs = await db.wipEvent.findMany({ where: { entries: { some: { bundleId } }, addedHow: { path: [bundleId, 'how'], equals: 'MANUAL' } }, orderBy: { createdAt: 'asc' }, take: 1, select: { addedHow: true } })
  return evs.length ? manualWhy((evs[0].addedHow as Record<string, unknown> | null)?.[bundleId]) : null
}

/** What is read of the entry that put pieces in a place, to say who has them (namedHolder). */
export const HOLDER_EVENT_SELECT = {
  type: true,
  contractor: { select: { name: true } },
  contractorSource: true,
  transfer: { select: { contractor: { select: { id: true, name: true } }, toStep: { select: { contractorId: true } } } },
} as const

/**
 * Who has pieces on our floor (Step 1–2, gap G2): from the entry that put them there — on the way, the contractor
 * the card gives them to (a send's own contractor is the sender's); at a stage, the one named when they came in.
 * Only the routing's planned contractor, nobody having named one: "(planned, not confirmed)". Null: nobody.
 */
export function namedHolder(
  ev: {
    type: string
    contractor: { name: string } | null
    contractorSource: string | null
    transfer: { contractor: { id: string; name: string } | null; toStep: { contractorId: string | null } } | null
  } | null,
): string | null {
  if (!ev) return null
  if (ev.type === 'DISPATCH') {
    const given = ev.transfer?.contractor
    if (!given) return null
    return given.id === ev.transfer?.toStep.contractorId ? `${given.name} (planned, not confirmed)` : given.name
  }
  if (!ev.contractor) return null
  return `${ev.contractor.name}${ev.contractorSource === 'PICKED' || ev.contractorSource === 'SIGNED_IN' ? '' : ' (planned, not confirmed)'}`
}

/** The status line of a bundle with nothing left on the floor and pieces packed: its cartons, else its receipts. */
export function packedWords(packed: BundlePacked[]): string | null {
  const cartons = [...new Set(packed.map((p) => p.carton).filter((c): c is string => !!c))]
  if (cartons.length) return `Packed in ${cartons.join(', ')}`
  const receipts = [...new Set(packed.map((p) => p.receipt))]
  return receipts.length ? `Packed into stock on ${receipts.join(', ')}` : null
}

/** The status line of a bundle whose pieces were all re-bundled in a wash lot (G18). */
export const rebundledWords = (into: BundlePage['rebundledInto']) => (into.length ? `Re-bundled into ${into.map((x) => bundleTail(x.code)).join(', ')}` : null)
