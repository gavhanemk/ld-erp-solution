import type { Prisma, WipBucket, WipEventType } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { currentContractorLogin, currentPaperEntry } from '../lib/requestContext'
import { refusePaperDouble } from './sticker/paperGuard'
import type { AddedOne } from './sticker/floorCapture'

/**
 * The production ledger: where the pieces of every bundle are, step by step.
 *
 * Each entry moves pieces of one bundle into (+) or out of (−) one place —
 * a bucket at a step, and the outside unit holding them when there is one.
 * The entries of an event add up to nothing, except a cutting's, which makes
 * the pieces. So nothing here is ever typed as a balance: a balance is the
 * sum of what moved, and an event that would take more out of a place than is
 * in it is refused before anything is written.
 *
 * Every write locks the order first, so two people saving at once on the same
 * order are taken one after the other and both see the true balance.
 */

type Db = Prisma.TransactionClient

export interface Move {
  stepId: string
  bundleId: string
  bucket: WipBucket
  /** Pieces: + into the place, − out of it. */
  qty: number
  vendorId?: string | null
  reworkStepId?: string | null
  /**
   * The pieces' size, when it is said rather than worked out: a size change
   * (out of the cut size, into the new one) and the undoing of an entry. Left
   * out, a bundle's pieces are its own size — or, in a bundle holding two
   * sizes since a size change, shared over the sizes it has at that place.
   */
  sizeId?: string | null
  /**
   * Why the pieces are damaged, rejected or short (docs/16 §4.4), from Masters →
   * Loss Reasons. Only on a move into or out of those buckets; it never splits a
   * balance, which is kept by place alone.
   */
  lossReasonId?: string | null
  /** Rejected at a check: the earlier stage that caused it (Step 5). Only on a move into rejected. */
  causedAtStepId?: string | null
}

/** The buckets a move may name a loss reason on. */
export const LOSS_BUCKETS: WipBucket[] = ['DAMAGED', 'REJECTED', 'SHORT']

export interface BalanceRow {
  stepId: string
  vendorId: string | null
  bucket: WipBucket
  bundleId: string
  reworkStepId: string | null
  qty: number
}

export const keyOf = (k: { stepId: string; vendorId?: string | null; bucket: WipBucket; bundleId: string; reworkStepId?: string | null }) =>
  `${k.stepId}|${k.vendorId ?? ''}|${k.bucket}|${k.bundleId}|${k.reworkStepId ?? ''}`

/** How a bucket reads in a sentence: "12 done at Stitching". */
export const PLACE: Record<WipBucket, string> = {
  TRANSIT: 'on the way to',
  WIP: 'in hand at',
  DONE: 'done at',
  REWORK: 'under repair at',
  DAMAGED: 'damaged at',
  REJECTED: 'rejected at',
  SHORT: 'short at',
  B_GRADE: 'set aside as B-grade at',
  SCRAPPED: 'written off at',
  PACKED: 'packed from',
  PACKED_B: 'packed as B-grade from',
}

/** Where the pieces stop: nothing moves out of these again. */
export const TERMINAL: WipBucket[] = ['SCRAPPED', 'PACKED', 'PACKED_B']

/** Takes the order's lock for the rest of the transaction. */
export async function lockMo(tx: Db, moId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM ld_erp.manufacturing_orders WHERE id = ${moId} FOR UPDATE`
  if (!rows.length) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
}

/** Every place on the order — or on one line of it — that holds pieces, with how many. */
export async function balancesOf(tx: Db, moId: string, moLineId?: string): Promise<BalanceRow[]> {
  const rows = await tx.wipEntry.groupBy({
    by: ['stepId', 'vendorId', 'bucket', 'bundleId', 'reworkStepId'],
    where: { moId, ...(moLineId ? { moLineId } : {}) },
    _sum: { qty: true },
  })
  return rows
    .map((r) => ({ stepId: r.stepId, vendorId: r.vendorId, bucket: r.bucket, bundleId: r.bundleId, reworkStepId: r.reworkStepId, qty: r._sum.qty ?? 0 }))
    .filter((r) => r.qty !== 0)
}

/** Moves to the same place (and, where it is said, of the same size and for the same loss reason) are one move. */
function merge(moves: Move[]): Move[] {
  const out = new Map<string, Move>()
  for (const m of moves) {
    const k = `${keyOf(m)}|${m.sizeId ?? ''}|${m.lossReasonId ?? ''}|${m.causedAtStepId ?? ''}`
    const had = out.get(k)
    if (had) had.qty += m.qty
    else out.set(k, { ...m, vendorId: m.vendorId ?? null, reworkStepId: m.reworkStepId ?? null, lossReasonId: m.lossReasonId ?? null, causedAtStepId: m.causedAtStepId ?? null })
  }
  return [...out.values()].filter((m) => m.qty !== 0)
}

/** Pieces of the given bundles at each place, size by size: keyOf(place) → size → pieces. */
export async function sizeBalancesOf(tx: Db, bundleIds: string[]) {
  const rows = bundleIds.length
    ? await tx.wipEntry.groupBy({
        by: ['stepId', 'vendorId', 'bucket', 'bundleId', 'reworkStepId', 'sizeId'],
        where: { bundleId: { in: bundleIds } },
        _sum: { qty: true },
      })
    : []
  const out = new Map<string, Map<string | null, number>>()
  for (const r of rows) {
    const q = r._sum.qty ?? 0
    if (!q) continue
    const k = keyOf(r)
    const at = out.get(k) ?? new Map<string | null, number>()
    at.set(r.sizeId, (at.get(r.sizeId) ?? 0) + q)
    out.set(k, at)
  }
  return out
}

/**
 * `qty` pieces shared over the sizes in `have`, in proportion to what each
 * holds and never past it (the largest remainders take the odd pieces): which
 * sizes go when part of a bundle holding two sizes moves on.
 */
export function shareOut(qty: number, have: Array<[string | null, number]>): Array<[string | null, number]> {
  const pool = have.filter(([, n]) => n > 0)
  const total = pool.reduce((s, [, n]) => s + n, 0)
  const take = Math.min(qty, total)
  if (take <= 0) return []
  const parts = pool.map(([size, n]) => {
    const exact = (take * n) / total
    return { size, n, q: Math.min(n, Math.floor(exact)), rest: exact - Math.floor(exact) }
  })
  let left = take - parts.reduce((s, p) => s + p.q, 0)
  for (const p of [...parts].sort((a, b) => b.rest - a.rest)) {
    if (left <= 0) break
    if (p.q < p.n) {
      p.q += 1
      left -= 1
    }
  }
  for (const p of parts) {
    while (left > 0 && p.q < p.n) {
      p.q += 1
      left -= 1
    }
  }
  return parts.filter((p) => p.q > 0).map((p) => [p.size, p.q])
}

export interface EventInput {
  moId: string
  type: WipEventType
  stepId?: string | null
  eventDate?: Date
  personName?: string | null
  vendorId?: string | null
  transferId?: string | null
  jobWorkOrderId?: string | null
  cuttingOrderId?: string | null
  fgReceiptId?: string | null
  reworkStepId?: string | null
  reason?: string | null
  notes?: string | null
  theirChallanNo?: string | null
  chargeQty?: number | null
  chargeRate?: number | null
  billNo?: string | null
  billDate?: Date | null
  reversalOfId?: string | null
  clientKey?: string | null
  createdById: string
  /**
   * Who did it (docs/16 R23): the signed-in contractor, or the one a supervisor
   * picked. Left out, the step's own contractor; null, nobody named.
   */
  contractorId?: string | null
  /**
   * The step whose planned contractor stands in when nobody is named, when it is not the
   * event's own: a send is filed under the step it goes to, but it is the sending step's work.
   */
  plannedStepId?: string | null
  /** The bundle was scanned, not picked or typed. */
  scanned?: boolean
  /** How each bundle was added, by bundle id (24 Dec 2026); added without scanning, with why (26 Dec 2026). */
  addedHow?: Record<string, AddedOne>
  /** The phone's clock when it was recorded; createdAt is the server's. */
  capturedAt?: Date | null
  /** The process's own fields, checked and kept with their labels (docs/16 R31; captureFields.ts snapshotOf). */
  data?: Prisma.InputJsonValue | null
  /** The wash lot it is recorded for (docs/16 §4): required on a REGROUP. */
  washLotId?: string | null
  moves: Move[]
  /** Said instead of the usual "more than there is" when a move cannot be made. */
  shortMessage?: (detail: string) => string
}

/**
 * Writes one event and its entries, inside the caller's transaction and after
 * the caller has taken the order's lock. Refuses, before writing anything,
 * any move that would take out of a place more pieces than it holds.
 */
export async function postEvent(tx: Db, e: EventInput) {
  const moves = merge(e.moves)
  if (!moves.length) throw new AppError('Nothing to record: every quantity is nought.', 400, 'NOTHING_TO_RECORD')
  for (const m of moves) {
    if (!Number.isInteger(m.qty)) throw new AppError('Pieces are whole numbers.', 400, 'NOT_WHOLE')
    if (m.lossReasonId && !LOSS_BUCKETS.includes(m.bucket)) throw new AppError('A loss reason goes only on damaged, rejected or short pieces.', 500, 'REASON_NOT_A_LOSS')
    if (m.causedAtStepId && m.bucket !== 'REJECTED') throw new AppError('The stage that caused it goes only on rejected pieces.', 500, 'CAUSED_AT_NOT_REJECTED')
  }
  // Pieces move, they do not appear: every bundle's moves net to nothing,
  // except where a cutting makes them, a split hands them to a new bundle, or
  // an undo takes back what a cutting made. A size change moves pieces out of
  // the size they were cut in and into their new one, where they lie: since
  // 26 Dec 2026 into another bundle of that size (12 Nov – 26 Dec, in their
  // own bundle), so every place keeps its count, as in a split.
  const splits = e.type === 'SPLIT'
  // A re-bundling of a wash lot's mixed bundles (docs/16 §4.2): like a split, every place keeps its count.
  const regroup = e.type === 'REGROUP'
  if (regroup && !e.washLotId) throw new AppError('A re-bundling names its wash lot.', 500, 'UNBALANCED')
  // Garments made outside, put onto the floor as they pass Incoming QC (job work Part 4), are added the same way.
  if (e.type === 'CUT' || e.type === 'OPENING' || e.type === 'JOB_WORK_IN') {
    if (moves.some((m) => m.qty < 0)) throw new AppError('A cutting, an opening entry or garments back from job work only add pieces.', 500, 'UNBALANCED')
  } else if (e.type === 'SIZE_CHANGE') {
    if (moves.some((m) => !m.sizeId)) throw new AppError('A size change says the size of every piece it moves.', 500, 'UNBALANCED')
    const place = new Map<string, number>()
    for (const m of moves) {
      const k = `${m.stepId}|${m.vendorId ?? ''}|${m.bucket}|${m.reworkStepId ?? ''}`
      place.set(k, (place.get(k) ?? 0) + m.qty)
    }
    if ([...place.values()].some((q) => q !== 0)) throw new AppError('A size change keeps every piece where it is.', 500, 'UNBALANCED')
  } else if (splits || regroup) {
    // A split hands pieces over where they lie: every place keeps its count.
    const place = new Map<string, number>()
    for (const m of moves) {
      const k = `${m.stepId}|${m.vendorId ?? ''}|${m.bucket}|${m.reworkStepId ?? ''}`
      place.set(k, (place.get(k) ?? 0) + m.qty)
    }
    if ([...place.values()].some((q) => q !== 0)) throw new AppError(regroup ? 'A re-bundling must keep every piece where it is.' : 'A split must keep every piece where it is.', 500, 'UNBALANCED')
  } else if (e.type !== 'REVERSAL') {
    const net = new Map<string, number>()
    for (const m of moves) net.set(m.bundleId, (net.get(m.bundleId) ?? 0) + m.qty)
    if ([...net.values()].some((q) => q !== 0)) throw new AppError('That entry does not add up: pieces would appear or vanish.', 500, 'UNBALANCED')
  }

  const bundleIds = [...new Set(moves.map((m) => m.bundleId))]
  const bundles = await tx.productionBundle.findMany({
    where: { id: { in: bundleIds } },
    select: { id: true, code: true, moId: true, moLineId: true, sizeId: true, parentId: true, washLotId: true },
  })
  const bundleById = new Map(bundles.map((b) => [b.id, b]))
  for (const id of bundleIds) {
    if (bundleById.get(id)?.moId !== e.moId) throw new AppError('One of those bundles is not on this order.', 400, 'BAD_BUNDLE')
  }
  if (splits) {
    // Pieces go only to new bundles made from the ones giving them, on the
    // same colour line.
    if (new Set(bundles.map((b) => b.moLineId)).size > 1) throw new AppError('A split stays on one colour line.', 500, 'UNBALANCED')
    const giving = new Set(moves.filter((m) => m.qty < 0).map((m) => m.bundleId))
    const taking = [...new Set(moves.filter((m) => m.qty > 0).map((m) => m.bundleId))]
    for (const id of taking) {
      const b = bundleById.get(id)!
      if (giving.has(id) || !b.parentId || !giving.has(b.parentId)) throw new AppError('A split hands pieces only to a new bundle made from the one giving them.', 500, 'UNBALANCED')
    }
    if (await tx.wipEntry.count({ where: { bundleId: { in: taking } } })) throw new AppError('A split hands pieces only to a new bundle.', 500, 'UNBALANCED')
  }
  if (regroup) {
    // Pieces leave the lot's own bundles and go only into brand-new bundles made out of the lot.
    const giving = [...new Set(moves.filter((m) => m.qty < 0).map((m) => m.bundleId))]
    const taking = [...new Set(moves.filter((m) => m.qty > 0).map((m) => m.bundleId))]
    if (giving.some((id) => taking.includes(id))) throw new AppError('A re-bundling cannot give and take in one bundle.', 500, 'UNBALANCED')
    const lot = await tx.washLot.findUniqueOrThrow({ where: { id: e.washLotId! }, select: { code: true } })
    const inLot = await tx.traceLink.findMany({ where: { parentKind: 'BUNDLE', childKind: 'WASH_LOT', childCode: lot.code, reversedAt: null }, select: { parentCode: true } })
    const lotCodes = new Set(inLot.map((l) => l.parentCode))
    if (giving.some((id) => !lotCodes.has(bundleById.get(id)!.code))) throw new AppError(`A re-bundling takes pieces only from the bundles in ${lot.code}.`, 500, 'UNBALANCED')
    if (taking.some((id) => bundleById.get(id)!.washLotId !== e.washLotId)) throw new AppError(`A re-bundling puts pieces only into bundles made out of ${lot.code}.`, 500, 'UNBALANCED')
    if (await tx.wipEntry.count({ where: { bundleId: { in: taking } } })) throw new AppError('A re-bundling puts pieces only into new bundles.', 500, 'UNBALANCED')
  }

  // Bundles that hold, or held, two sizes since a size change: their pieces are counted size by size.
  const mixed = new Set(
    (await tx.sizeChange.findMany({ where: { fromBundleId: { in: bundleIds }, toBundleId: null }, select: { fromBundleId: true } })).map((c) => c.fromBundleId),
  )
  const bySize = mixed.size || moves.some((m) => m.sizeId) ? await sizeBalancesOf(tx, bundleIds) : new Map<string, Map<string | null, number>>()

  const outs = moves.filter((m) => m.qty < 0)
  if (outs.length) {
    const have = new Map((await balancesOf(tx, e.moId)).map((r) => [keyOf(r), r.qty]))
    const sayShort = async (m: Move, held: number) => {
      const [step, vendor] = await Promise.all([
        tx.mOStep.findUnique({ where: { id: m.stepId }, select: { name: true } }),
        m.vendorId ? tx.supplier.findUnique({ where: { id: m.vendorId }, select: { name: true } }) : null,
      ])
      const detail = `${bundleById.get(m.bundleId)!.code}: ${held} ${PLACE[m.bucket]} ${step?.name ?? 'that step'}${vendor ? ` (${vendor.name})` : ''}`
      return new AppError(e.shortMessage ? e.shortMessage(detail) : `${detail}, so ${-m.qty} is more than there is.`, 409, 'NOT_ENOUGH_PIECES')
    }
    // Moves out of one place for two reasons are two moves: they take from it together.
    const taking = new Map<string, number>()
    for (const m of outs) {
      const held = have.get(keyOf(m)) ?? 0
      const took = (taking.get(keyOf(m)) ?? 0) - m.qty
      taking.set(keyOf(m), took)
      if (held - took < 0) throw await sayShort({ ...m, qty: -took }, held)
    }
    // Where a move says its size, that size must hold the pieces: a size change takes only pieces
    // still in the size they were cut in, and an undo only what is still where the entry put it.
    const sized = new Map<string, number>()
    for (const m of outs.filter((x) => x.sizeId)) {
      const k = `${keyOf(m)}|${m.sizeId}`
      sized.set(k, (sized.get(k) ?? 0) - m.qty)
      const heldOfSize = bySize.get(keyOf(m))?.get(m.sizeId!) ?? 0
      if (heldOfSize < sized.get(k)!) throw await sayShort(m, heldOfSize)
    }
  }

  // Each move's pieces, size by size. A bundle of one size: its own. A bundle holding two sizes:
  // what leaves a place is shared over the sizes there, and what arrives takes the sizes that left.
  const parts: Array<{ m: Move; sizeId: string | null; qty: number }> = []
  for (const id of bundleIds) {
    const b = bundleById.get(id)!
    const mine = moves.filter((m) => m.bundleId === id)
    if (!mixed.has(id)) {
      for (const m of mine) parts.push({ m, sizeId: m.sizeId ?? b.sizeId, qty: m.qty })
      continue
    }
    const left = new Map<string, Map<string | null, number>>()
    const at = (m: Move) => left.get(keyOf(m)) ?? new Map(bySize.get(keyOf(m)) ?? [])
    const pool = new Map<string | null, number>()
    for (const m of mine.filter((x) => x.qty < 0)) {
      const here = at(m)
      const shares: Array<[string | null, number]> = m.sizeId ? [[m.sizeId, -m.qty]] : shareOut(-m.qty, [...here.entries()])
      const given = shares.reduce((s, [, q]) => s + q, 0)
      if (given < -m.qty) shares.push([b.sizeId, -m.qty - given])
      for (const [size, q] of shares) {
        parts.push({ m, sizeId: size, qty: -q })
        pool.set(size, (pool.get(size) ?? 0) + q)
        here.set(size, (here.get(size) ?? 0) - q)
      }
      left.set(keyOf(m), here)
    }
    for (const m of mine.filter((x) => x.qty > 0)) {
      if (m.sizeId) {
        parts.push({ m, sizeId: m.sizeId, qty: m.qty })
        continue
      }
      const shares = shareOut(m.qty, [...pool.entries()])
      const got = shares.reduce((s, [, q]) => s + q, 0)
      if (got < m.qty) shares.push([b.sizeId, m.qty - got])
      for (const [size, q] of shares) {
        parts.push({ m, sizeId: size, qty: q })
        pool.set(size, (pool.get(size) ?? 0) - q)
      }
    }
  }

  if (regroup) {
    // Sizes do not change in a wash (R26): at each place, each colour line and size nets to zero.
    const net = new Map<string, number>()
    for (const { m, sizeId, qty } of parts) {
      const k = `${m.stepId}|${m.vendorId ?? ''}|${m.bucket}|${m.reworkStepId ?? ''}|${bundleById.get(m.bundleId)!.moLineId}|${sizeId ?? ''}`
      net.set(k, (net.get(k) ?? 0) + qty)
    }
    if ([...net.values()].some((q) => q !== 0)) throw new AppError('A re-bundling keeps each size and colour: pieces cannot change size in a wash.', 400, 'SIZE_CHANGED')
  }

  // Who did it, and how that was settled (R23, owner 12 Dec 2026): a contractor's own login
  // records itself and nobody else, whatever the request said; a contractor named on the
  // request was picked by a supervisor; with nobody named, the step's planned contractor —
  // which nobody has confirmed, and reports say so. From a paper card (docs/16 §22) the card's
  // contractor, confirmed when they signed or thumbed it.
  const signedIn = currentContractorLogin()
  const paper = currentPaperEntry()
  // The same work entered twice (P1): a phone save kept with no signal, arriving after the card was entered.
  if (!paper) await refusePaperDouble(tx, e.type, e.stepId ?? null, e.capturedAt ?? null, moves.map((m) => m.bundleId))
  const plannedAt = e.plannedStepId ?? e.stepId
  const planned = signedIn || e.contractorId !== undefined || !plannedAt ? null : ((await tx.mOStep.findUnique({ where: { id: plannedAt }, select: { contractorId: true } }))?.contractorId ?? null)
  const contractorId = signedIn ?? (e.contractorId !== undefined ? e.contractorId : planned)
  // A contractor picked must be one still in use (24 Dec 2026, audit G23).
  if (!signedIn && e.contractorId) {
    const c = await tx.contractor.findUnique({ where: { id: e.contractorId }, select: { isActive: true, name: true } })
    if (!c?.isActive) throw new AppError(`${c?.name ?? 'That contractor'} is not in use: pick another, or leave it as not said.`, 400, 'BAD_CONTRACTOR')
  }
  const contractorSource = !contractorId
    ? null
    : signedIn
      ? ('SIGNED_IN' as const)
      : paper
        ? paper.signed
          ? ('PAPER' as const)
          : ('PLANNED' as const)
        : e.contractorId !== undefined
          ? ('PICKED' as const)
          : ('PLANNED' as const)
  // A sticker confirmed without a scan becomes "Scanned" at its first real scan (26 Dec 2026, the owner).
  const scannedIds = Object.entries(e.addedHow ?? {})
    .filter(([, v]) => v === 'SCANNED')
    .map(([id]) => id)
  if (scannedIds.length) {
    await tx.productionBundle.updateMany({ where: { id: { in: scannedIds }, confirmedHow: 'MANUAL' }, data: { confirmedHow: 'SCANNED', confirmedAt: new Date(), confirmedById: e.createdById } })
  }
  return tx.wipEvent.create({
    data: {
      moId: e.moId,
      type: e.type,
      stepId: e.stepId ?? null,
      eventDate: e.eventDate ?? new Date(),
      personName: e.personName ?? null,
      vendorId: e.vendorId ?? null,
      transferId: e.transferId ?? null,
      jobWorkOrderId: e.jobWorkOrderId ?? null,
      cuttingOrderId: e.cuttingOrderId ?? null,
      fgReceiptId: e.fgReceiptId ?? null,
      reworkStepId: e.reworkStepId ?? null,
      reason: e.reason ?? null,
      notes: e.notes ?? null,
      theirChallanNo: e.theirChallanNo ?? null,
      chargeQty: e.chargeQty ?? null,
      chargeRate: e.chargeRate ?? null,
      billNo: e.billNo ?? null,
      billDate: e.billDate ?? null,
      reversalOfId: e.reversalOfId ?? null,
      clientKey: e.clientKey ?? null,
      createdById: e.createdById,
      contractorId,
      contractorSource,
      scanned: e.scanned ?? false,
      ...(e.addedHow && Object.keys(e.addedHow).length ? { addedHow: e.addedHow } : {}),
      capturedAt: e.capturedAt ?? null,
      ...(e.data != null ? { data: e.data } : {}),
      washLotId: e.washLotId ?? null,
      cardEntryId: paper?.cardEntryId ?? null,
      entries: {
        create: parts.map(({ m, sizeId, qty }) => {
          const b = bundleById.get(m.bundleId)!
          return {
            eventType: e.type,
            moId: e.moId,
            stepId: m.stepId,
            bundleId: m.bundleId,
            moLineId: b.moLineId,
            sizeId,
            vendorId: m.vendorId ?? null,
            bucket: m.bucket,
            qty,
            reworkStepId: m.reworkStepId ?? null,
            lossReasonId: m.lossReasonId ?? null,
            causedAtStepId: m.causedAtStepId ?? null,
          }
        }),
      },
    },
  })
}

/**
 * Undoes an event by writing its entries turned round — only while the pieces
 * are still where it put them. Inside the caller's transaction; takes the
 * order's lock itself.
 */
export async function reverseEvent(tx: Db, eventId: string, reason: string, userId: string) {
  const ev = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { moId: true } })
  if (!ev) throw new AppError('That entry was not found.', 404, 'NOT_FOUND')
  await lockMo(tx, ev.moId)
  const full = await tx.wipEvent.findUniqueOrThrow({ where: { id: eventId }, include: { entries: true } })
  if (full.reversedAt) throw new AppError('That entry has already been undone.', 409, 'ALREADY_UNDONE')
  if (full.type === 'REVERSAL') throw new AppError('An undo cannot itself be undone; record the work again instead.', 400, 'IS_UNDO')
  const reversal = await postEvent(tx, {
    moId: full.moId,
    type: 'REVERSAL',
    stepId: full.stepId,
    transferId: full.transferId,
    jobWorkOrderId: full.jobWorkOrderId,
    cuttingOrderId: full.cuttingOrderId,
    fgReceiptId: full.fgReceiptId,
    vendorId: full.vendorId,
    washLotId: full.washLotId,
    reversalOfId: full.id,
    reason,
    createdById: userId,
    // Each entry taken back in its own size, so a bundle holding two sizes gets back exactly what it gave,
    // and with its own loss reason, so the undo nets the same rows (docs/16 §4.4).
    moves: full.entries.map((x) => ({ stepId: x.stepId, bundleId: x.bundleId, bucket: x.bucket, qty: -x.qty, vendorId: x.vendorId, reworkStepId: x.reworkStepId, sizeId: x.sizeId, lossReasonId: x.lossReasonId, causedAtStepId: x.causedAtStepId })),
    shortMessage: (detail) => `It cannot be undone: some of those pieces have moved on since (${detail}). Undo what came after it first.`,
  })
  await tx.wipEvent.update({ where: { id: full.id }, data: { reversedAt: new Date() } })
  return { event: full, reversal }
}

/**
 * What came into and went out of each place, by kind of event, leaving out
 * events that were undone (and the undoing). The figures a step shows —
 * received, done, sent on — are read off this.
 */
export async function flowsOf(tx: Db, moId: string, moLineId?: string) {
  const where = { moId, ...(moLineId ? { moLineId } : {}), eventType: { not: 'REVERSAL' as const }, event: { reversedAt: null } }
  const [ins, outs] = await Promise.all([
    tx.wipEntry.groupBy({ by: ['stepId', 'vendorId', 'bucket', 'eventType'], where: { ...where, qty: { gt: 0 } }, _sum: { qty: true } }),
    tx.wipEntry.groupBy({ by: ['stepId', 'vendorId', 'bucket', 'eventType'], where: { ...where, qty: { lt: 0 } }, _sum: { qty: true } }),
  ])
  const shape = (r: (typeof ins)[number]) => ({ stepId: r.stepId, vendorId: r.vendorId, bucket: r.bucket, eventType: r.eventType, qty: Math.abs(r._sum.qty ?? 0) })
  return { ins: ins.map(shape), outs: outs.map(shape) }
}
