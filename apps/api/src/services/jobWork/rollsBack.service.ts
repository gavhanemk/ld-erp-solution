import type { JobWorkByCountReason, Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { createPackages, lockPackage, recordPackageMove, stickerDefaults } from '../package.service'
import { writeLinks } from '../sticker/traceLinks.service'

/*
 * The same sticker comes back (docs/15 §24, owner 15–16 Dec 2026).
 *
 * The challan line is the stock: its quantity, value, GST and ITC-04. A sticker
 * only says which of that quantity a roll is. A line that went out on stickers
 * (JobWorkChallanRoll rows) comes back by them:
 *
 *   - a roll scanned or picked from the list comes back as itself — processed
 *     (grade Q when the order is inspected), unused (grade A, no charge), or
 *     made into another item (a new sticker, linked to it);
 *   - part of a roll back is cut off as a child; the rest stays at the job
 *     worker on the original, still with them, not short;
 *   - a whole roll back measuring less: the clerk calls the difference process
 *     loss (with its reason) or short — held against the job worker with no
 *     sticker until a later receipt, process loss or a write-off clears it;
 *   - what cannot be read comes back by count: new stickers at the metres
 *     typed, linked to the challan line, and the line's open stickers closed for
 *     the same quantity, oldest first, within its lot and customer receipt.
 *
 * The balance rule, for lines sent with stickers:
 *   Still with job worker = quantity on its stickers still there + short held.
 * Every receipt, cancel and close keeps it: an operation that would break a
 * line that held is refused, never smoothed over.
 *
 * Stock (the ledger) is written by the receipt as before, with stickers:
 * 'caller' — this module moves exactly the stickers named, never the oldest.
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const TOL = 0.0005

/** References written on package moves and hand-overs by a receipt by sticker. */
export const BACK_REF = 'JOB_WORK_RETURN'
export const UNUSED_REF = 'JOB_WORK_RETURN_UNUSED'
export const BY_COUNT_REF = 'JOB_WORK_BY_COUNT'
export const REOPEN_REF = 'JOB_WORK_REOPENED'
export const SHORT_CLEARED_REF = 'JOB_WORK_SHORT_CLEARED'
export const CANCELLED_REF = 'JOB_WORK_RETURN_CANCELLED'
/** An inspection's mark on the stickers it held for rework: what Send back for rework sends (B5). */
export const REWORK_HOLD_REF = 'JOB_WORK_REWORK_HOLD'
/** Sent on to another job worker by count (B12-1): the parent line's stickers closed for what went. */
export const SENT_ON_BY_COUNT_REF = 'JOB_WORK_SENT_ON_BY_COUNT'
/** Every reference a receipt's own sticker moves carry: what its cancel takes back. */
export const RECEIPT_REFS = [BACK_REF, UNUSED_REF, BY_COUNT_REF, REOPEN_REF]
/** The trace link events this module writes; every event id starts with the receipt's id. */
export const BY_COUNT_EVENT = 'JOB_WORK_BY_COUNT'
export const MADE_INTO_EVENT = 'JOB_WORK_BACK'
export const JOB_WORK_OUT_REF = 'JOB_WORK_CHALLAN'

export const BY_COUNT_REASONS = ['TORN_OR_MISSING', 'REROLLED_OR_JOINED', 'CANT_TELL'] as const
export const BY_COUNT_WORDS: Record<JobWorkByCountReason, string> = {
  TORN_OR_MISSING: 'sticker torn or missing',
  REROLLED_OR_JOINED: 're-rolled or joined at the job worker',
  CANT_TELL: "can't tell which roll",
}

const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).min(0, 'A quantity cannot be below nothing').max(9_999_999, 'That quantity looks like a typo')
const pos = z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Each roll holds more than nothing').max(9_999_999, 'That quantity looks like a typo')

/** One roll back, scanned or picked from the line's list (docs/15 §24 B1, B2). */
export const rollBackSchema = z.object({
  packageId: z.string().min(1, 'Name the roll'),
  /** Scanned at the desk; false: picked from the list (a torn sticker, reprinted — B12-3). */
  scanned: z.boolean().default(true),
  as: z.enum(['PROCESSED', 'UNUSED', 'MADE_INTO']),
  /** What came back on it as itself, measured (processed, or unused). */
  backQty: qty.default(0),
  /** Is the whole roll back (B2)? No: the rest stays at the job worker on this sticker. */
  wholeRoll: z.boolean(),
  /** Whole roll back measuring less: the part called short, held against the job worker. */
  shortQty: qty.optional(),
  lossQty: qty.optional(),
  lossReasonId: z.string().min(1).optional().nullable(),
  damagedQty: qty.optional(),
  damagedReasonId: z.string().min(1).optional().nullable(),
  /** Made into another item: the input used from this roll to make what came back. */
  usedQty: qty.optional(),
})
export type RollBackIn = z.infer<typeof rollBackSchema>

/** What came back that cannot be read: received by count (B11). */
export const byCountSchema = z.object({
  reason: z.enum(BY_COUNT_REASONS),
  as: z.enum(['PROCESSED', 'UNUSED']).default('PROCESSED'),
  /** The lot, when the line has more than one; null: lot not known. */
  lotNo: z.string().trim().max(80).nullable().optional(),
  /** The challan line, when the item is open on more than one challan of this job worker (B11-3). */
  challanLineId: z.string().min(1).nullable().optional(),
  /** Each new roll and its quantity; a roll joined from two challan lines names its parts (B11-5). */
  rolls: z
    .array(z.object({ qty: pos, parts: z.array(z.object({ challanLineId: z.string().min(1), qty: pos })).max(10).optional() }))
    .min(1, 'Type each roll that came back')
    .max(200),
  /** Process loss on what came back by count (re-rolled shorter), with its reason. */
  lossQty: qty.optional(),
  lossReasonId: z.string().min(1).optional().nullable(),
})
export type ByCountIn = z.infer<typeof byCountSchema>

/** Short held with no sticker, cleared on this receipt (B12-2). Came back: by count instead. */
export const shortClearSchema = z.object({
  challanLineId: z.string().min(1),
  qty: pos,
  as: z.enum(['LOSS', 'LOST']),
  reasonId: z.string().min(1, 'Say why — pick a loss reason'),
})

/** One order line received by sticker, on Receive back. */
export const stickersBackSchema = z.object({
  rolls: z.array(rollBackSchema).max(500).default([]),
  byCount: byCountSchema.nullable().optional(),
  shorts: z.array(shortClearSchema).max(50).default([]),
  /** Made into another item: each new roll that came back and its quantity. */
  madeInto: z.array(pos).max(200).optional(),
  /** Scanned by mistake and put right: their label is on another roll, still at the job worker (B11-4). */
  wrongLabel: z.array(z.string().min(1)).max(50).default([]),
})
export type StickersBackIn = z.infer<typeof stickersBackSchema>

// ─── What a line holds at the job worker ───

export interface OpenSticker {
  id: string
  code: string
  qty: number
  lotNo: string | null
  customerGrnId: string | null
  /** The grade it went out with: what it goes back to when a receipt is cancelled. */
  sentGrade: string
  createdAt: Date
}

export interface StickerLine {
  challanLineId: string
  lineNo: number
  challanId: string
  challanNumber: string
  jobWorkerId: string
  unitStoreId: string
  itemId: string
  orderLineId: string | null
  /** Went out on stickers: the balance rule holds for it. */
  withStickers: boolean
  /** Every sticker the line ever sent (rolls on the challan), by id. */
  rolls: Map<string, { lotNo: string | null; customerGrnId: string | null; grade: string }>
  /** Its stickers still at the job worker. */
  open: OpenSticker[]
  /** Its stickers closed by count and not reopened (B11-2). */
  closedByCount: Array<{ id: string; code: string; qty: number; parentId: string | null; lotNo: string | null; customerGrnId: string | null }>
  shortHeld: number
  pending: number
}

/** A challan line's label on links and messages: "JW-2627-0012/1". */
export const lineLabel = (l: { challanNumber: string; lineNo: number }) => `${l.challanNumber}/${l.lineNo}`

/**
 * Which challans a document holding or clearing a short belongs to: a receipt, its own
 * challan; a challan sent on by count, the challans it settled (their lines it took from).
 * A sticker may be short on two challans at once (sent again after coming back short), so a
 * short is held and cleared per challan, never per sticker.
 */
async function challansOfDocs(db: Tx, refIds: string[]): Promise<Map<string, Set<string>>> {
  const ids = [...new Set(refIds)]
  const out = new Map<string, Set<string>>()
  if (!ids.length) return out
  const add = (ref: string, challanId: string) => out.set(ref, (out.get(ref) ?? new Set()).add(challanId))
  for (const r of await db.jobWorkReturn.findMany({ where: { id: { in: ids } }, select: { id: true, challanId: true } })) add(r.id, r.challanId)
  for (const x of await db.jobWorkChallanSource.findMany({ where: { line: { challanId: { in: ids } } }, select: { line: { select: { challanId: true } }, parentLine: { select: { challanId: true } } } })) {
    add(x.line.challanId, x.parentLine.challanId)
  }
  return out
}

/**
 * The lines asked for, with their stickers at the job worker, the short held
 * against them and what is still out — the balance rule's three figures.
 */
export async function stickerLines(db: Tx, challanLineIds: string[]): Promise<Map<string, StickerLine>> {
  const ids = [...new Set(challanLineIds)]
  if (!ids.length) return new Map()
  const lines = await db.jobWorkChallanLine.findMany({
    where: { id: { in: ids } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      qty: true,
      itemId: true,
      orderLineId: true,
      challanId: true,
      challan: { select: { challanNumber: true, toWarehouseId: true, jobWorkerId: true, status: true, lines: { orderBy: { id: 'asc' }, select: { id: true } } } },
      rolls: { where: { packageId: { not: null } }, select: { packageId: true, lotNo: true, customerGrnId: true, grade: true } },
    },
  })
  const rootIds = lines.flatMap((l) => l.rolls.map((r) => r.packageId!))
  // The stickers themselves, and the pieces cut from them on a receipt (closed by count, or back).
  const pkgs = rootIds.length
    ? await db.stockPackage.findMany({ where: { OR: [{ id: { in: rootIds } }, { parentId: { in: rootIds } }] }, select: { id: true, code: true, qty: true, status: true, warehouseId: true, lotNo: true, parentId: true, createdAt: true } })
    : []
  // Closed by count: the last receipt move on it says so, and its receipt is not cancelled.
  const closedIds = pkgs.filter((p) => p.status === 'EMPTY').map((p) => p.id)
  const lastMoves = closedIds.length
    ? await db.stockPackageMove.findMany({ where: { packageId: { in: closedIds } }, orderBy: { createdAt: 'desc' }, select: { packageId: true, referenceType: true, referenceId: true, qty: true } })
    : []
  // A receipt cancelled since, and its undo, are passed over: what closed it is what still stands.
  const cancelled = new Set(
    (await db.jobWorkReturn.findMany({ where: { id: { in: [...new Set(lastMoves.map((m) => m.referenceId).filter((x): x is string => !!x))] }, cancelledAt: { not: null } }, select: { id: true } })).map((r) => r.id),
  )
  const lastOf = new Map<string, { referenceType: string | null; qty: number }>()
  for (const m of lastMoves) {
    if (lastOf.has(m.packageId) || m.referenceType === CANCELLED_REF || (m.referenceId && cancelled.has(m.referenceId))) continue
    lastOf.set(m.packageId, { referenceType: m.referenceType, qty: Number(m.qty) })
  }
  // A sticker sent again (rework to the same job worker, or on to another) is on more than one challan line:
  // it is out on the latest challan that sent it and is not cancelled — never on two lines at once.
  const sentOn = rootIds.length
    ? await db.jobWorkChallanRoll.findMany({
        where: { packageId: { in: rootIds }, line: { challan: { status: { not: 'CANCELLED' } } } },
        select: { packageId: true, lineId: true, line: { select: { challan: { select: { createdAt: true } } } } },
      })
    : []
  const latestLineOf = new Map<string, string>()
  for (const r of [...sentOn].sort((a, b) => a.line.challan.createdAt.getTime() - b.line.challan.createdAt.getTime())) latestLineOf.set(r.packageId!, r.lineId)
  // Short held: whole rolls back short (their receipt's hand-overs back), less what was cleared since —
  // each against the challan whose receipt held or cleared it.
  const allIds = pkgs.map((p) => p.id)
  const handovers = allIds.length
    ? await db.packageHandover.findMany({
        where: { packageId: { in: allIds }, status: 'COUNTED', referenceType: { in: [BACK_REF, UNUSED_REF, SHORT_CLEARED_REF] } },
        select: { packageId: true, referenceType: true, referenceId: true, shortQty: true, settledQty: true },
      })
    : []
  const docChallans = await challansOfDocs(db, handovers.map((h) => h.referenceId).filter((x): x is string => !!x))
  // What is still out, per challan — a cancelled challan has nothing out: its goods were never
  // kept, or came straight back, so its lines' own quantity is never the fallback here.
  const pending = new Map<string, number>()
  const { stillOut } = await import('../../routes/inventory.routes')
  const cancelledChallans = new Set(lines.filter((l) => l.challan.status === 'CANCELLED').map((l) => l.challanId))
  for (const l of lines) if (cancelledChallans.has(l.challanId)) pending.set(l.id, 0)
  for (const challanId of [...new Set(lines.map((l) => l.challanId))].filter((id) => !cancelledChallans.has(id))) {
    for (const o of await stillOut(db, challanId)) pending.set(o.line.id, o.outstanding)
  }

  const out = new Map<string, StickerLine>()
  for (const l of lines) {
    const rolls = new Map(l.rolls.map((r) => [r.packageId!, { lotNo: r.lotNo, customerGrnId: r.customerGrnId, grade: r.grade }]))
    const rootOf = (p: { id: string; parentId: string | null }) => (rolls.has(p.id) ? p.id : p.parentId && rolls.has(p.parentId) ? p.parentId : null)
    const mine = pkgs.filter((p) => rootOf(p) != null)
    /** Out on this line, not on a later challan that sent it again. */
    const ours = (rootId: string) => (latestLineOf.get(rootId) ?? l.id) === l.id
    const open = mine
      .filter((p) => rolls.has(p.id) && ours(p.id) && p.status === 'IN_STOCK' && p.warehouseId === l.challan.toWarehouseId)
      .map((p) => ({ id: p.id, code: p.code, qty: round3(Number(p.qty)), lotNo: rolls.get(p.id)!.lotNo ?? p.lotNo, customerGrnId: rolls.get(p.id)!.customerGrnId, sentGrade: rolls.get(p.id)!.grade, createdAt: p.createdAt }))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.code.localeCompare(b.code))
    const closedByCount = mine
      .filter((p) => p.status === 'EMPTY' && ours(rootOf(p)!) && lastOf.get(p.id)?.referenceType === BY_COUNT_REF)
      .map((p) => {
        const root = rolls.get(rootOf(p)!)!
        return { id: p.id, code: p.code, qty: round3(-(lastOf.get(p.id)?.qty ?? 0)), parentId: p.parentId, lotNo: root.lotNo ?? p.lotNo, customerGrnId: root.customerGrnId }
      })
    const mineIds = new Set(mine.map((p) => p.id))
    const held = handovers
      .filter((h) => mineIds.has(h.packageId) && (!h.referenceId || docChallans.get(h.referenceId)?.has(l.challanId) === true))
      .reduce((t, h) => t + (h.referenceType === SHORT_CLEARED_REF ? -Number(h.settledQty) : Number(h.shortQty) - Number(h.settledQty)), 0)
    out.set(l.id, {
      challanLineId: l.id,
      lineNo: l.challan.lines.findIndex((x) => x.id === l.id) + 1,
      challanId: l.challanId,
      challanNumber: l.challan.challanNumber,
      jobWorkerId: l.challan.jobWorkerId,
      unitStoreId: l.challan.toWarehouseId,
      itemId: l.itemId,
      orderLineId: l.orderLineId,
      withStickers: rolls.size > 0,
      rolls,
      open,
      closedByCount,
      shortHeld: round3(Math.max(0, held)),
      pending: round3(pending.get(l.id) ?? Number(l.qty)),
    })
  }
  return out
}

/** The balance rule's gap: still out less what its stickers and the short held account for. */
export const gapOf = (l: StickerLine) => round3(l.pending - l.open.reduce((t, s) => t + s.qty, 0) - l.shortHeld)

/**
 * The balance rule kept (docs/15 §24): every line sent with stickers that
 * balanced before still balances after. A line that did not balance before (sent
 * before stickers came back by sticker) may stay as it was, but is never made worse.
 */
export async function assertBalanceKept(db: Tx, before: Map<string, StickerLine>, unitName?: string) {
  const after = await stickerLines(db, [...before.keys()])
  for (const [id, a] of after) {
    if (!a.withStickers) continue
    const was = before.get(id)
    const gapAfter = gapOf(a)
    const gapBefore = was ? gapOf(was) : 0
    if (Math.abs(gapAfter) > 0.0015 && Math.abs(gapAfter - gapBefore) > 0.0015) {
      const onStickers = round3(a.open.reduce((t, s) => t + s.qty, 0))
      throw new AppError(
        `${lineLabel(a)} would no longer balance: ${a.pending} still with ${unitName ?? 'the job worker'}, but ${onStickers} on its stickers there${a.shortHeld ? ` + ${a.shortHeld} short held` : ''}. Nothing was saved — tell your ERP administrator.`,
        409,
        'STICKER_BALANCE',
      )
    }
  }
  return after
}

// ─── The plan: what a receipt does to a line's stickers ───

export interface RollOp {
  packageId: string
  code: string
  as: 'PROCESSED' | 'UNUSED' | 'MADE_INTO'
  held: number
  back: number
  whole: boolean
  short: number
  loss: { qty: number; reasonId: string } | null
  damaged: { qty: number; reasonId: string } | null
  used: number
  scanned: boolean
}
export interface ClosureOp {
  packageId: string
  code: string
  qty: number
  outcome: 'BY_COUNT' | 'LOSS' | 'LOST' | 'USED'
  reasonId?: string | null
  why: string
  /** The reference its moves carry, when not the receipt's own (sent on by count). */
  ref?: string
}
export interface SwapOp {
  /** A sticker closed by count, scanned now: opened again (B11-2). */
  reopen: { packageId: string; code: string; qty: number; parentId: string | null }
  closeInstead: ClosureOp[]
}
export interface NewRollOp {
  qty: number
  /** Joined from more than one challan line: made after every receipt of the Receive back is written. */
  later?: boolean
  /** The challan line(s) it came back on, by count: DOCUMENT → PACKAGE. */
  lineLinks: Array<{ label: string; qty: number }>
  /** The roll(s) it was made from: PACKAGE → PACKAGE. */
  rollLinks: Array<{ code: string; qty: number }>
}
/** A sticker reprinted for the wrong roll, put right when the real one turns up (B11-2). */
export interface IdentityOp {
  /** Back in our store under its code, though the roll was another one. */
  returned: { packageId: string; code: string }
  /** The open roll that really came back then: it takes the returned one's place in the store. */
  open: { packageId: string; code: string; qty: number }
}
export interface StickerPlan {
  rolls: RollOp[]
  swaps: SwapOp[]
  identities: IdentityOp[]
  wrongLabel: Array<{ packageId: string; code: string }>
  closures: ClosureOp[]
  newRolls: NewRollOp[]
  shortCleared: Array<{ qty: number; as: 'BY_COUNT' | 'LOSS' | 'LOST'; reasonId: string | null }>
  byCount: { qty: number; reason: JobWorkByCountReason } | null
  /** Lot of the new stickers made by count; null when not known. */
  lotNo: string | null
}

export const emptyPlan = (): StickerPlan => ({ rolls: [], swaps: [], identities: [], wrongLabel: [], closures: [], newRolls: [], shortCleared: [], byCount: null, lotNo: null })

/** What one challan line of a receipt adds up to, from its plan (in the line's units). */
export interface PlannedPart {
  challanLineId: string
  orderLineId: string | null
  received: number
  unworked: number
  processLoss: number
  damaged: number
  lost: number
  /** Input used to make what came back (a conversion); the same item: what came back. */
  used: number
  consumed: number
  byCountQty: number
  plan: StickerPlan
  /** For the trace and the messages. */
  notes: string[]
}

/** Closes `qty` from a line's open stickers, oldest first, within the lot and customer receipt when known. */
function closeFromOpen(
  open: OpenSticker[],
  qtyToClose: number,
  within: { lotNo?: string | null; lotKnown: boolean; customerGrnId?: string | null },
  outcome: ClosureOp['outcome'],
  why: string,
  reasonId: string | null,
  taken: Map<string, number>,
): { closures: ClosureOp[]; left: number } {
  let left = round3(qtyToClose)
  const closures: ClosureOp[] = []
  for (const s of open) {
    if (left <= TOL) break
    if (within.lotKnown && (s.lotNo ?? null) !== (within.lotNo ?? null)) continue
    if (within.customerGrnId !== undefined && (s.customerGrnId ?? null) !== (within.customerGrnId ?? null)) continue
    const has = round3(s.qty - (taken.get(s.id) ?? 0))
    if (has <= TOL) continue
    const t = round3(Math.min(has, left))
    taken.set(s.id, round3((taken.get(s.id) ?? 0) + t))
    closures.push({ packageId: s.id, code: s.code, qty: t, outcome, reasonId, why })
    left = round3(left - t)
  }
  return { closures, left }
}

/**
 * The plan for one order line received by sticker (Receive back): each roll to
 * its own challan line, by count to the line picked (or the only one), and the
 * shorts cleared — checked against what each line holds, and summed into the
 * figures each receipt line saves. `lines` are the challan lines this order line
 * (and, for a roll scanned from another challan of the job worker, that
 * challan's line) is open on.
 */
export async function planStickersBack(
  tx: Tx,
  a: {
    jobWorkerId: string
    jobWorkerName: string
    orderNumber: string
    mode: 'SAME_ITEM' | 'CONVERTS'
    yieldPerInput: number
    /** The challan lines of this order line that are open (this receipt may settle). */
    openLineIds: string[]
    /** The order's allowed loss %: a whole roll measuring further from its sticker than this is warned of (B11-4). */
    lossNormPct: number
    input: StickersBackIn
    /** Checks a loss reason fits and gives who pays. */
    reasonFor: (id: string, what: string) => { id: string }
  },
): Promise<{ parts: PlannedPart[]; flags: string[]; lines: Map<string, StickerLine> }> {
  const flags: string[] = []
  const lines = await stickerLines(tx, a.openLineIds)
  const parts = new Map<string, PlannedPart>()
  const partOf = (l: StickerLine) => {
    const p = parts.get(l.challanLineId) ?? { challanLineId: l.challanLineId, orderLineId: l.orderLineId, received: 0, unworked: 0, processLoss: 0, damaged: 0, lost: 0, used: 0, consumed: 0, byCountQty: 0, plan: emptyPlan(), notes: [] }
    parts.set(l.challanLineId, p)
    return p
  }
  // Stickers already taken by this receipt (a roll named twice, or closed by count and scanned too).
  const taken = new Map<string, number>()
  const named = new Set<string>()

  // ── Each roll scanned or picked ──
  for (const r of a.input.rolls) {
    if (named.has(r.packageId)) throw new AppError('The same roll is named twice on this receipt.', 400, 'ROLL_TWICE')
    named.add(r.packageId)
    let line = [...lines.values()].find((l) => l.open.some((s) => s.id === r.packageId))
    let reopened: SwapOp | null = null
    let identity: { line: StickerLine; op: IdentityOp } | null = null
    const asked = round3((r.backQty ?? 0) + (r.shortQty ?? 0) + (r.lossQty ?? 0) + (r.damagedQty ?? 0) + (r.usedQty ?? 0))
    // Part of it was closed by count, and now more of it is here than it holds: that part is opened again (B11-2).
    if (line && line.closedByCount.some((c) => c.parentId === r.packageId)) {
      const s0 = line.open.find((s) => s.id === r.packageId)!
      if (asked > round3(s0.qty - (taken.get(s0.id) ?? 0)) + TOL) {
        reopened = await reopenPlan(tx, line, r.packageId, taken)
        flags.push(`Part of ${reopened.reopen.code} had been closed by count; it is open again, and ${reopened.closeInstead.map((c) => c.code).join(', ')} closed in its place`)
      }
    }
    if (!line) {
      // Its own challan line, whatever that challan's state: a line settled by count still knows its rolls.
      let closedOn = [...lines.values()].find((l) => l.closedByCount.some((c) => c.id === r.packageId || c.parentId === r.packageId))
      if (!closedOn && ![...lines.values()].some((l) => l.rolls.has(r.packageId))) {
        const own = await otherChallanLine(tx, a.jobWorkerId, a.jobWorkerName, r.packageId)
        lines.set(own.challanLineId, own)
        if (own.closedByCount.some((c) => c.id === r.packageId || c.parentId === r.packageId)) closedOn = own
      }
      if (closedOn) {
        reopened = await reopenPlan(tx, closedOn, r.packageId, taken)
        line = closedOn
        flags.push(`${reopened.reopen.code} had been closed by count; it is back on ${lineLabel(closedOn)}, and ${reopened.closeInstead.map((c) => c.code).join(', ')} closed in its place`)
      } else if ((identity = await identityPlan(tx, [...lines.values()], r.packageId, taken))) {
        // Back already, picked from the list as this code, but it was another roll; here is the real one (B11-2).
        line = identity.line
        flags.push(
          `${identity.op.returned.code} came back earlier picked from the list, but that roll was ${identity.op.open.code}: ${identity.op.returned.code} is back now, and ${identity.op.open.code} takes its place in the store — reprint ${identity.op.open.code} for the roll there that carries ${identity.op.returned.code}'s label`,
        )
      } else {
        line = await otherChallanLine(tx, a.jobWorkerId, a.jobWorkerName, r.packageId)
        lines.set(line.challanLineId, line)
        const there = await stickerLines(tx, [line.challanLineId])
        line = there.get(line.challanLineId)!
        lines.set(line.challanLineId, line)
        if (!line.open.some((s) => s.id === r.packageId)) {
          const pkg = await tx.stockPackage.findUnique({ where: { id: r.packageId }, select: { code: true } })
          throw new AppError(`${pkg?.code ?? 'That roll'} is not at ${a.jobWorkerName} any more on ${lineLabel(line)}.`, 409, 'NOT_AT_UNIT')
        }
        flags.push(`${line.open.find((s) => s.id === r.packageId)!.code} is on ${line.challanNumber}: taken on its own challan`)
      }
    }
    const p = partOf(line)
    if (reopened) p.plan.swaps.push(reopened)
    if (identity) p.plan.identities.push(identity.op)
    const s = identity
      ? { id: identity.op.returned.packageId, code: identity.op.returned.code, qty: identity.op.open.qty }
      : reopened
        ? { id: reopened.reopen.packageId, code: reopened.reopen.code, qty: round3((line.open.find((o) => o.id === reopened!.reopen.packageId)?.qty ?? 0) + reopened.reopen.qty) }
        : line.open.find((o) => o.id === r.packageId)!
    const held = round3(s.qty - (taken.get(s.id) ?? 0))
    const back = round3(r.backQty ?? 0)
    const short = round3(r.shortQty ?? 0)
    const loss = round3(r.lossQty ?? 0)
    const damaged = round3(r.damagedQty ?? 0)
    const used = round3(r.usedQty ?? 0)
    if (r.as === 'MADE_INTO' && a.mode !== 'CONVERTS') throw new AppError(`${s.code}: ${a.orderNumber} brings back the same item; "made into" is for a process that makes something else.`, 400, 'NOT_CONVERTING')
    if (r.as !== 'MADE_INTO' && used > 0) throw new AppError(`${s.code}: "used" is for what it was made into.`, 400, 'BAD_ROLL')
    if (short > 0 && !r.wholeRoll) throw new AppError(`${s.code}: short is for a whole roll back measuring less. Part of a roll back leaves the rest at ${a.jobWorkerName}.`, 400, 'SHORT_NOT_WHOLE')
    if (loss > 0 && !r.lossReasonId) throw new AppError(`${s.code}: say why ${loss} was lost in the process — pick a loss reason.`, 400, 'NO_LOSS_REASON')
    if (damaged > 0 && !r.damagedReasonId) throw new AppError(`${s.code}: say why ${damaged} was damaged there — pick a loss reason.`, 400, 'DAMAGE_REASON')
    const accounted = round3(back + short + loss + damaged + used)
    if (accounted > held + TOL) {
      throw new AppError(`${s.code} holds ${held} at ${a.jobWorkerName}; ${accounted} is more than that (back ${back}${used ? ` + used ${used}` : ''}${loss ? ` + loss ${loss}` : ''}${damaged ? ` + damaged ${damaged}` : ''}${short ? ` + short ${short}` : ''}). Check the measure, or whether it is another roll.`, 400, 'OVER_ROLL')
    }
    if (r.wholeRoll && Math.abs(accounted - held) > TOL) {
      throw new AppError(
        `${s.code}: the whole roll is back measuring ${back}, against ${held} sent. Say what the ${round3(held - accounted)} difference is — process loss (with its reason) or short.`,
        400,
        'ROLL_DIFFERENCE',
      )
    }
    if (!r.wholeRoll && accounted >= held - TOL) throw new AppError(`${s.code}: all of it is accounted for — say the whole roll is back.`, 400, 'ROLL_IS_WHOLE')
    if (accounted <= TOL) throw new AppError(`${s.code}: say what came back on it.`, 400, 'NOTHING_ON_ROLL')
    taken.set(s.id, round3((taken.get(s.id) ?? 0) + accounted))
    // Only when the difference is not declared (short, process loss, damaged): a declared difference is what happened.
    if (r.wholeRoll && r.as !== 'MADE_INTO' && back > 0 && short + loss + damaged <= TOL && Math.abs(held - back) > (held * Math.max(0, a.lossNormPct)) / 100 + TOL) {
      flags.push(`${s.code} measures ${back} against ${held} it went out with — more than the ${a.lossNormPct}% the process allows: check it is not another roll's sticker`)
    }
    const lossRef = loss > 0 ? { qty: loss, reasonId: a.reasonFor(r.lossReasonId!, `${s.code}: process loss`).id } : null
    const damagedRef = damaged > 0 ? { qty: damaged, reasonId: a.reasonFor(r.damagedReasonId!, `${s.code}: damaged there`).id } : null
    p.plan.rolls.push({ packageId: s.id, code: s.code, as: r.as, held, back, whole: r.wholeRoll, short, loss: lossRef, damaged: damagedRef, used, scanned: r.scanned })
    // A torn sticker, the roll known: picked from the list, so it gets a new label (B12-3).
    if (!r.scanned && !identity && back > 0) flags.push(`${s.code} was picked from the list, not scanned: reprint its sticker`)
    if (r.as === 'PROCESSED') p.received = round3(p.received + back)
    else p.unworked = round3(p.unworked + back)
    p.used = round3(p.used + (r.as === 'PROCESSED' ? back : used))
    p.processLoss = round3(p.processLoss + loss)
    p.damaged = round3(p.damaged + damaged)
    // What it settles of what went out: all but the short, which stays with the job worker.
    p.consumed = round3(p.consumed + back + loss + damaged + used)
  }

  // ── Scanned by mistake and put right: the label is on another roll (B11-4) ──
  for (const id of a.input.wrongLabel) {
    const l = [...lines.values()].find((x) => x.open.some((o) => o.id === id))
    if (!l) throw new AppError('A sticker flagged as on another roll is not at this job worker.', 400, 'NOT_AT_UNIT')
    partOf(l).plan.wrongLabel.push({ packageId: id, code: l.open.find((o) => o.id === id)!.code })
  }

  // ── Made into another item: each new roll, linked to the rolls it was made from ──
  if (a.input.madeInto?.length) {
    const madeFrom = [...parts.values()].flatMap((p) => p.plan.rolls.filter((r) => r.as === 'MADE_INTO' && r.used > 0).map((r) => ({ part: p, r })))
    const usedTotal = round3(madeFrom.reduce((t, x) => t + x.r.used, 0))
    if (!(usedTotal > 0)) throw new AppError('Say which rolls the new rolls were made from, and how much of each was used.', 400, 'MADE_FROM')
    const outTotal = round3(a.input.madeInto.reduce((t, q) => t + q, 0))
    // What came back, shared over the challan lines by what each one's rolls gave.
    for (const p of new Set(madeFrom.map((x) => x.part))) {
      const share = madeFrom.filter((x) => x.part === p).reduce((t, x) => t + x.r.used, 0) / usedTotal
      p.received = round3(p.received + outTotal * share)
    }
    // Each new roll goes on the receipt of the line that gave most of it, linked to every roll used.
    const main = [...new Set(madeFrom.map((x) => x.part))].sort((x, y) => y.used - x.used)[0]
    for (const q of a.input.madeInto) {
      main.plan.newRolls.push({ qty: q, lineLinks: [], rollLinks: madeFrom.map((x) => ({ code: x.r.code, qty: round3((x.r.used * q) / outTotal) })) })
    }
    // Rounding: what the parts received adds up to what came back.
    const sum = round3([...parts.values()].reduce((t, p) => t + p.received, 0))
    main.received = round3(main.received + outTotal - sum)
  }

  // ── By count ──
  const bc = a.input.byCount
  if (bc) {
    if (a.mode === 'CONVERTS' && bc.as === 'PROCESSED') throw new AppError(`What ${a.orderNumber} makes comes back as new rolls made into it, not by count of what went out.`, 400, 'BY_COUNT_CONVERTS')
    const withStickers = a.openLineIds.map((id) => lines.get(id)!).filter((l) => l.withStickers)
    // Each new roll's challan line(s): its parts, the line picked, or the only line open.
    const only = withStickers.length === 1 ? withStickers[0] : null
    const pick = bc.challanLineId ? lines.get(bc.challanLineId) ?? (await stickerLines(tx, [bc.challanLineId])).get(bc.challanLineId) : only
    if (bc.challanLineId && pick && pick.jobWorkerId !== a.jobWorkerId) throw new AppError(`${lineLabel(pick)} went to another job worker.`, 400, 'WRONG_JOB_WORKER')
    if (pick) lines.set(pick.challanLineId, pick)
    const want = new Map<string, number>()
    for (const r of bc.rolls) {
      if (r.parts?.length) {
        const sum = round3(r.parts.reduce((t, x) => t + x.qty, 0))
        if (Math.abs(sum - r.qty) > TOL) throw new AppError(`A joined roll of ${r.qty} is split as ${sum}: the parts must add up to the roll.`, 400, 'JOINED_PARTS')
        for (const x of r.parts) {
          if (!lines.has(x.challanLineId)) {
            const l = (await stickerLines(tx, [x.challanLineId])).get(x.challanLineId)
            if (!l || l.jobWorkerId !== a.jobWorkerId) throw new AppError('A joined roll names a challan line of another job worker.', 400, 'WRONG_JOB_WORKER')
            lines.set(x.challanLineId, l)
          }
          want.set(x.challanLineId, round3((want.get(x.challanLineId) ?? 0) + x.qty))
        }
      } else {
        if (!pick) {
          throw new AppError(
            `${a.orderNumber}'s item is open on ${withStickers.map((l) => l.challanNumber).join(', ')}: pick the challan the rolls received by count came back on.`,
            400,
            'PICK_CHALLAN',
          )
        }
        want.set(pick.challanLineId, round3((want.get(pick.challanLineId) ?? 0) + r.qty))
      }
    }
    const lossTotal = round3(bc.lossQty ?? 0)
    if (lossTotal > 0 && !bc.lossReasonId) throw new AppError('Say why the rolls received by count lost what they did — pick a loss reason.', 400, 'NO_LOSS_REASON')
    const lossReason = lossTotal > 0 ? a.reasonFor(bc.lossReasonId!, 'Received by count: process loss').id : null
    const total = round3([...want.values()].reduce((t, q) => t + q, 0))
    const whyWords = BY_COUNT_WORDS[bc.reason]
    let lossLeft = lossTotal
    let i = 0
    for (const [lineId, q] of want) {
      const l = lines.get(lineId)!
      if (!l.withStickers) throw new AppError(`${lineLabel(l)} did not go out on stickers: receive it by quantity.`, 400, 'NOT_BY_STICKER')
      const lots = [...new Set(l.open.map((s) => s.lotNo ?? null))]
      if (bc.lotNo === undefined && lots.length > 1) {
        throw new AppError(`${lineLabel(l)} has rolls of ${lots.length} lots (${lots.map((x) => x ?? 'no lot').join(', ')}): pick the lot of the rolls received by count, or "Lot not known".`, 400, 'PICK_LOT')
      }
      const lotKnown = bc.lotNo !== undefined && bc.lotNo !== null
      const lotNo = lotKnown ? bc.lotNo! : lots.length === 1 ? lots[0] : null
      const lossHere = i === want.size - 1 ? lossLeft : round3((lossTotal * q) / total)
      lossLeft = round3(lossLeft - lossHere)
      i++
      const p = partOf(l)
      // The line's open stickers close for what came back and what was lost: within the lot, and the customer receipt when one.
      const grns = [...new Set(l.open.filter((s) => !lotKnown || (s.lotNo ?? null) === lotNo).map((s) => s.customerGrnId ?? null))]
      const within = { lotNo, lotKnown, ...(grns.length === 1 ? { customerGrnId: grns[0] } : {}) }
      const closedBack = closeFromOpen(l.open, q, within, 'BY_COUNT', whyWords, null, taken)
      const closedLoss = lossHere > 0 ? closeFromOpen(l.open, lossHere, within, 'LOSS', 'process loss on what came back by count', lossReason, taken) : { closures: [], left: 0 }
      p.plan.closures.push(...closedBack.closures, ...closedLoss.closures)
      // Nothing open left in it: what came back settles short held instead (a later receipt, B12-2).
      const fromShort = round3(closedBack.left + closedLoss.left)
      if (fromShort > TOL) {
        if (fromShort > l.shortHeld + TOL) {
          const open = round3(l.open.filter((s) => !lotKnown || (s.lotNo ?? null) === lotNo).reduce((t, s) => t + s.qty, 0))
          throw new AppError(
            `${round3(q + lossHere)} came back by count on ${lineLabel(l)}${lotKnown ? ` (lot ${lotNo})` : ''}, but only ${open} is on its stickers at ${a.jobWorkerName}${l.shortHeld ? ` and ${l.shortHeld} short held` : ''}.`,
            400,
            'BY_COUNT_OVER',
          )
        }
        p.plan.shortCleared.push({ qty: fromShort, as: 'BY_COUNT', reasonId: null })
      }
      if (bc.as === 'PROCESSED') p.received = round3(p.received + q)
      else p.unworked = round3(p.unworked + q)
      p.used = round3(p.used + (bc.as === 'PROCESSED' ? q : 0))
      p.processLoss = round3(p.processLoss + lossHere)
      p.consumed = round3(p.consumed + q + lossHere)
      p.byCountQty = round3(p.byCountQty + q)
      p.plan.byCount = { qty: p.byCountQty, reason: bc.reason }
      p.plan.lotNo = lotNo
    }
    // One new sticker per roll typed, on the receipt of its (first) line, linked to every line it came back on.
    for (const r of bc.rolls) {
      const partsOf = r.parts?.length ? r.parts : [{ challanLineId: pick!.challanLineId, qty: r.qty }]
      const home = partOf(lines.get(partsOf[0].challanLineId)!)
      home.plan.newRolls.push({ qty: r.qty, later: partsOf.length > 1, lineLinks: partsOf.map((x) => ({ label: lineLabel(lines.get(x.challanLineId)!), qty: x.qty })), rollLinks: [] })
    }
  }

  // ── Short held, cleared as process loss or lost (B12-2) ──
  for (const sc of a.input.shorts) {
    const l = lines.get(sc.challanLineId) ?? (await stickerLines(tx, [sc.challanLineId])).get(sc.challanLineId)
    if (!l || l.jobWorkerId !== a.jobWorkerId) throw new AppError('That short is not held against this job worker.', 400, 'NOT_HELD')
    lines.set(l.challanLineId, l)
    const already = round3([...(parts.get(l.challanLineId)?.plan.shortCleared ?? [])].reduce((t, x) => t + x.qty, 0))
    if (sc.qty > l.shortHeld - already + TOL) throw new AppError(`Only ${round3(l.shortHeld - already)} is held short on ${lineLabel(l)}.`, 400, 'OVER_SHORT')
    const reason = a.reasonFor(sc.reasonId, `Short on ${lineLabel(l)}`).id
    const p = partOf(l)
    p.plan.shortCleared.push({ qty: sc.qty, as: sc.as, reasonId: reason })
    if (sc.as === 'LOSS') p.processLoss = round3(p.processLoss + sc.qty)
    else p.lost = round3(p.lost + sc.qty)
    p.consumed = round3(p.consumed + sc.qty)
  }

  // ── A line settled with stickers still open (B11-6, B12-5) ──
  for (const p of parts.values()) {
    const l = lines.get(p.challanLineId)!
    const left = round3(l.pending - p.consumed)
    const stillOpen = l.open.filter((s) => round3(s.qty - (taken.get(s.id) ?? 0)) > TOL)
    const newShort = round3(p.plan.rolls.reduce((t, r) => t + r.short, 0))
    const shortLeft = round3(l.shortHeld + newShort - p.plan.shortCleared.reduce((t, x) => t + x.qty, 0))
    if (left <= TOL && stillOpen.length) {
      throw new AppError(
        `This receipt settles everything still out on ${lineLabel(l)}, but ${stillOpen.map((s) => `${s.code} (${round3(s.qty - (taken.get(s.id) ?? 0))})`).join(', ')} ${stillOpen.length === 1 ? 'is' : 'are'} still open at ${a.jobWorkerName}. Say what happened to ${stillOpen.length === 1 ? 'it' : 'them'}: it came back too, it is still there (correct what was received), or it was used, lost in the process, or lost.`,
        409,
        'STICKER_STILL_OPEN',
        // For the screen's three ways out (B12-5): which stickers, how much each still holds, on which line.
        { challanLineId: l.challanLineId, label: lineLabel(l), stickers: stillOpen.map((s) => ({ id: s.id, code: s.code, qty: round3(s.qty - (taken.get(s.id) ?? 0)) })) },
      )
    }
    if (left < -TOL) {
      throw new AppError(`${round3(p.consumed)} settled on ${lineLabel(l)}, but only ${l.pending} is still out there.`, 400, 'OVER_RETURN')
    }
    void shortLeft
  }
  return { parts: [...parts.values()], flags, lines }
}

/** A sticker closed by count, scanned after all: open it again, and close another of the same line in its place (B11-2). */
async function reopenPlan(tx: Tx, l: StickerLine, scannedId: string, taken: Map<string, number>): Promise<SwapOp> {
  // Closed whole (the sticker itself), or in part (pieces cut from it and closed).
  const self = l.closedByCount.find((c) => c.id === scannedId)
  const pieces = l.closedByCount.filter((c) => c.parentId === scannedId)
  const restore = round3((self?.qty ?? 0) + pieces.reduce((t, c) => t + c.qty, 0))
  const pkg = await tx.stockPackage.findUniqueOrThrow({ where: { id: scannedId }, select: { code: true } })
  const like = self ?? pieces[0]
  const within = { lotNo: like?.lotNo ?? null, lotKnown: like?.lotNo != null, customerGrnId: like?.customerGrnId ?? null }
  const others = l.open.filter((s) => s.id !== scannedId)
  let { closures, left } = closeFromOpen(others, restore, within, 'BY_COUNT', 'closed in place of a roll found after all', null, taken)
  // Not in its lot: any open roll of the line.
  if (left > TOL) {
    const more = closeFromOpen(others, left, { lotKnown: false }, 'BY_COUNT', 'closed in place of a roll found after all', null, taken)
    closures = [...closures, ...more.closures]
    left = more.left
  }
  if (left > TOL) {
    throw new AppError(
      `${pkg.code} was closed by count on an earlier receipt, and no other roll of ${lineLabel(l)} is still open at the job worker to close in its place. Nothing was saved — tell your ERP administrator.`,
      409,
      'REOPEN_NO_OTHER',
    )
  }
  return { reopen: { packageId: scannedId, code: pkg.code, qty: restore, parentId: null }, closeInstead: closures }
}

/**
 * A sticker back in our store, picked from the list (not scanned) on an earlier receipt of one of
 * these lines, scanned now on a roll at the job worker: the roll picked then was another one. The
 * oldest open roll of the same line and lot takes its place in the store (B11-2).
 */
async function identityPlan(tx: Tx, lines: StickerLine[], packageId: string, taken: Map<string, number>): Promise<{ line: StickerLine; op: IdentityOp } | null> {
  const l = lines.find((x) => x.rolls.has(packageId))
  if (!l) return null
  const pkg = await tx.stockPackage.findUnique({ where: { id: packageId }, select: { id: true, code: true, status: true, warehouseId: true } })
  if (!pkg || pkg.status !== 'IN_STOCK' || pkg.warehouseId === l.unitStoreId) return null
  const back = await tx.packageHandover.findFirst({ where: { packageId, referenceType: { in: [BACK_REF, UNUSED_REF] }, status: 'COUNTED' }, orderBy: { createdAt: 'desc' }, select: { scanned: true } })
  if (!back || back.scanned) return null
  const lot = l.rolls.get(packageId)?.lotNo ?? null
  const other = l.open.find((o) => o.id !== packageId && (o.lotNo ?? null) === lot && !(taken.get(o.id) ?? 0)) ?? l.open.find((o) => o.id !== packageId && !(taken.get(o.id) ?? 0))
  if (!other) return null
  taken.set(other.id, other.qty)
  return { line: l, op: { returned: { packageId: pkg.id, code: pkg.code }, open: { packageId: other.id, code: other.code, qty: other.qty } } }
}

/** A roll scanned that is on another challan of the job worker (B11-3), or refused when another job worker has it. */
async function otherChallanLine(tx: Tx, jobWorkerId: string, jobWorkerName: string, packageId: string): Promise<StickerLine> {
  const pkg = await tx.stockPackage.findUnique({ where: { id: packageId }, select: { id: true, code: true, parentId: true } })
  if (!pkg) throw new AppError('That roll does not exist.', 404, 'NOT_FOUND')
  const roll = await tx.jobWorkChallanRoll.findFirst({
    where: { packageId: { in: [pkg.id, ...(pkg.parentId ? [pkg.parentId] : [])] }, line: { challan: { status: { not: 'CANCELLED' } } } },
    orderBy: { id: 'desc' },
    select: { lineId: true, line: { select: { challan: { select: { challanNumber: true, jobWorkerId: true, jobWorker: { select: { name: true } } } } } } },
  })
  if (!roll) throw new AppError(`${pkg.code} did not go out to a job worker on any challan.`, 409, 'NOT_OUT')
  if (roll.line.challan.jobWorkerId !== jobWorkerId) {
    throw new AppError(`${pkg.code} went out on ${roll.line.challan.challanNumber} to ${roll.line.challan.jobWorker.name}, not ${jobWorkerName}: it cannot come back on this receipt.`, 409, 'OTHER_JOB_WORKER')
  }
  return (await stickerLines(tx, [roll.lineId])).get(roll.lineId)!
}

/**
 * The stickers that came back on one receipt line and are still in a store and grade: the rolls
 * back as themselves (or the pieces of them cut since), and the new ones made on it by count or
 * made into (B5). Inspection and rework take from these, never from another receipt's.
 */
export async function stickersOfReturnLine(db: Tx, returnLineId: string, at: { warehouseId: string; grade: string }) {
  const rl = await db.jobWorkReturnLine.findUnique({ where: { id: returnLineId }, select: { returnId: true, challanLineId: true } })
  if (!rl) return []
  const roots = (await db.jobWorkChallanRoll.findMany({ where: { lineId: rl.challanLineId, packageId: { not: null } }, select: { packageId: true } })).map((r) => r.packageId!)
  const back = (await db.stockPackageMove.findMany({ where: { referenceId: rl.returnId, type: 'RETURNED' }, select: { packageId: true } })).map((m) => m.packageId)
  const first = await db.stockPackage.findMany({
    where: { OR: [{ id: { in: back } }, { sourceType: 'JOB_WORK_RETURN', sourceLineId: returnLineId }] },
    select: { id: true, parentId: true, sourceLineId: true },
  })
  const rootSet = new Set(roots)
  let ids = first.filter((p) => p.sourceLineId === returnLineId || rootSet.has(p.id) || (p.parentId != null && rootSet.has(p.parentId))).map((p) => p.id)
  // Pieces cut from them since (an inspection that split one), two generations deep.
  for (let depth = 0; depth < 2 && ids.length; depth++) {
    const kids = (await db.stockPackage.findMany({ where: { parentId: { in: ids } }, select: { id: true } })).map((k) => k.id)
    ids = [...new Set([...ids, ...kids])]
  }
  if (!ids.length) return []
  return db.stockPackage.findMany({ where: { id: { in: ids }, status: 'IN_STOCK', warehouseId: at.warehouseId, grade: at.grade }, orderBy: [{ createdAt: 'asc' }, { code: 'asc' }], select: { id: true, code: true, qty: true } })
}

/**
 * Sent on to another job worker by count (B12-1): the parent lines' stickers at the first
 * job worker are closed for what went, oldest first, as the challan leaves — the goods reach
 * the next one without stickers. The onward challan's cancel opens them again.
 */
export async function closeSentOnByCount(
  tx: Tx,
  a: { challanId: string; challanNumber: string; fromName: string; toName: string; why: string; userId: string; sources: Array<{ parentLineId: string; qty: number }> },
) {
  const lines = await stickerLines(tx, a.sources.map((s) => s.parentLineId))
  const taken = new Map<string, number>()
  for (const s of a.sources) {
    const l = lines.get(s.parentLineId)
    if (!l?.withStickers || (!l.open.length && l.shortHeld <= TOL)) continue
    const { closures, left } = closeFromOpen(l.open, s.qty, { lotKnown: false }, 'BY_COUNT', `to ${a.toName}: ${a.why}`, null, taken)
    const unit = (await tx.item.findUnique({ where: { id: l.itemId }, select: { uom: { select: { symbol: true } } } }))?.uom?.symbol ?? ''
    const ctx: ApplyCtx = {
      returnId: a.challanId,
      returnNumber: a.challanNumber,
      returnLineId: '',
      line: l,
      jobWorkerName: a.fromName,
      storeId: l.unitStoreId,
      grade: 'A',
      spot: { itemId: l.itemId, ownership: 'OWNED', ownerCustomerId: null, brandId: null },
      unit,
      userId: a.userId,
    }
    for (const c of closures) await closeSticker(tx, ctx, { ...c, ref: SENT_ON_BY_COUNT_REF })
    // More went on than its stickers hold: the short held there (no sticker) went on too.
    const fromShort = round3(Math.min(left, l.shortHeld))
    if (fromShort > TOL) await clearShortHeld(tx, ctx, { qty: fromShort, as: 'SENT_ON', reasonId: null })
  }
  return lines
}

// ─── Carrying the plan out (after the receipt has written the stock) ───

export interface ApplyCtx {
  returnId: string
  returnNumber: string
  returnLineId: string
  line: StickerLine
  jobWorkerName: string
  /** Our store it comes back into. */
  storeId: string
  /** Q when the order is inspected, else A. */
  grade: 'Q' | 'A'
  /** What came back, for new stickers: the item, owner and share. */
  spot: { itemId: string; ownership: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId: string | null; brandId: string | null }
  unit: string
  userId: string
}

const moveRef = (ctx: ApplyCtx, ref: string) => ({ referenceType: ref, referenceId: ctx.returnId, referenceNumber: ctx.returnNumber })

/** A piece cut off a sticker at the job worker, for part of it (B2), or to close part of it (B11-2). */
async function cutAtUnit(tx: Tx, ctx: ApplyCtx, pkgId: string, take: number, why: string, ref: string, moveType: 'TRANSFERRED' | 'SPLIT') {
  const pkg = await lockPackage(tx, pkgId)
  const has = round3(Number(pkg.qty))
  const t = round3(take)
  const left = round3(has - t)
  const [part] = await createPackages(tx, {
    spot: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId },
    packType: pkg.packType,
    packUnit: pkg.packUnit ?? null,
    qtys: [t],
    lotNo: pkg.lotNo,
    supplierLot: pkg.supplierLot,
    rack: null,
    notes: `${t} ${ctx.unit} of ${pkg.code}: ${why}`,
    sourceType: 'SPLIT',
    sourceId: pkg.sourceId,
    sourceRef: pkg.sourceRef,
    grnLineId: pkg.grnLineId,
    sourceLineId: pkg.sourceLineId ?? null,
    parentId: pkg.id,
    userId: ctx.userId,
    fromPackage: true,
    unit: ctx.unit,
    itemName: '',
    grade: pkg.grade,
  })
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: left } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: moveType,
    qty: -t,
    balanceAfter: left,
    warehouseId: pkg.warehouseId,
    ...(moveType === 'TRANSFERRED' ? { toWarehouseId: ctx.storeId } : {}),
    ...moveRef(ctx, ref),
    relatedPackageId: part.id,
    notes: `${t} ${ctx.unit} ${why} as ${part.code}; ${left} ${ctx.unit} still at ${ctx.jobWorkerName} on this sticker`,
    userId: ctx.userId,
    holderKind: 'VENDOR',
    holderId: ctx.line.jobWorkerId,
  })
  return { id: part.id, code: part.code, qty: t }
}

/** A sticker (or the piece cut for it) closed at the job worker: what happened to it. */
async function closeSticker(tx: Tx, ctx: ApplyCtx, c: ClosureOp) {
  const pkg = await lockPackage(tx, c.packageId)
  if (pkg.status !== 'IN_STOCK' || pkg.warehouseId !== ctx.line.unitStoreId) throw new AppError(`${pkg.code} is no longer at ${ctx.jobWorkerName}.`, 409, 'NOT_AT_UNIT')
  const has = round3(Number(pkg.qty))
  const refType = c.ref ?? (c.outcome === 'BY_COUNT' ? BY_COUNT_REF : BACK_REF)
  const target = c.qty < has - TOL ? await cutAtUnit(tx, ctx, pkg.id, c.qty, c.ref === SENT_ON_BY_COUNT_REF ? 'sent on' : c.outcome === 'BY_COUNT' ? 'came back by count' : 'closed', refType, 'SPLIT') : { id: pkg.id, code: pkg.code, qty: has }
  await tx.stockPackage.update({ where: { id: target.id }, data: { status: 'EMPTY', qty: 0, rack: null } })
  const base = { packageId: target.id, balanceAfter: 0, warehouseId: ctx.line.unitStoreId, userId: ctx.userId, holderKind: 'VENDOR' as const, holderId: ctx.line.jobWorkerId }
  if (c.outcome === 'BY_COUNT') {
    await recordPackageMove(tx, {
      ...base,
      type: 'CORRECTED',
      qty: -target.qty,
      ...moveRef(ctx, refType),
      notes: c.ref === SENT_ON_BY_COUNT_REF ? `Sent on by count on ${ctx.returnNumber} (${c.why})` : `Closed by count on ${ctx.returnNumber} (${c.why}): came back as new stickers`,
    })
  } else if (c.outcome === 'USED') {
    await recordPackageMove(tx, { ...base, type: 'CONSUMED', qty: -target.qty, ...moveRef(ctx, BACK_REF), notes: `Used at ${ctx.jobWorkerName}: ${target.qty} ${ctx.unit}` })
  } else {
    await recordPackageMove(tx, { ...base, type: 'LOSS', qty: -target.qty, ...moveRef(ctx, BACK_REF), lossReasonId: c.reasonId ?? null, notes: `${c.outcome === 'LOST' ? 'Lost' : 'Process loss'} at ${ctx.jobWorkerName}: ${target.qty} ${ctx.unit} (${c.why})` })
  }
  // All of a sticker closed: the way out to the job worker is done.
  if (target.id === pkg.id) await closeOutward(tx, ctx, pkg.id)
}

async function closeOutward(tx: Tx, ctx: ApplyCtx, packageId: string) {
  const outward = await tx.packageHandover.findFirst({ where: { packageId, toKind: 'VENDOR', toId: ctx.line.jobWorkerId, status: 'IN_TRANSIT', referenceType: JOB_WORK_OUT_REF } })
  if (outward) await tx.packageHandover.update({ where: { id: outward.id }, data: { status: 'COUNTED', receivedQty: outward.sentQty, receivedAt: new Date(), receivedById: ctx.userId } })
  return outward
}

/** New stickers for rolls received by count or made into, linked to their challan lines or rolls. */
export async function makeNewRolls(tx: Tx, ctx: ApplyCtx, rolls: NewRollOp[], plan: Pick<StickerPlan, 'byCount' | 'lotNo'>) {
  const item = await tx.item.findUniqueOrThrow({ where: { id: ctx.spot.itemId }, select: { name: true, categoryId: true, packType: true, packUnit: true, packQty: true, uom: { select: { symbol: true, name: true } } } })
  const d = await stickerDefaults(tx, item)
  const made = await createPackages(tx, {
    spot: { itemId: ctx.spot.itemId, warehouseId: ctx.storeId, ownership: ctx.spot.ownership, ownerCustomerId: ctx.spot.ownerCustomerId, brandId: ctx.spot.brandId },
    packType: d.packType,
    packUnit: d.packUnit,
    qtys: rolls.map((n) => n.qty),
    lotNo: plan.lotNo,
    notes: plan.byCount ? `Received by count on ${ctx.returnNumber} (${BY_COUNT_WORDS[plan.byCount.reason]})` : `Made at ${ctx.jobWorkerName}, back on ${ctx.returnNumber}`,
    sourceType: 'JOB_WORK_RETURN',
    sourceId: ctx.returnId,
    sourceRef: ctx.returnNumber,
    sourceLineId: ctx.returnLineId,
    userId: ctx.userId,
    unit: ctx.unit,
    itemName: item.name,
    grade: ctx.grade,
  })
  const links = made.flatMap((pkg, i) => [
    ...rolls[i].lineLinks.map((x) => ({ parentKind: 'DOCUMENT' as const, parentCode: x.label, childKind: 'PACKAGE' as const, childCode: pkg.code, qty: x.qty, uom: ctx.unit, eventType: BY_COUNT_EVENT, eventId: `${ctx.returnId}:${pkg.id}:${x.label}` })),
    ...rolls[i].rollLinks.map((x) => ({ parentKind: 'PACKAGE' as const, parentCode: x.code, childKind: 'PACKAGE' as const, childCode: pkg.code, qty: x.qty, uom: ctx.unit, eventType: MADE_INTO_EVENT, eventId: `${ctx.returnId}:${pkg.id}:${x.code}` })),
  ])
  await writeLinks(tx, links)
  return `${made.length} new ${made.length === 1 ? 'sticker' : 'stickers'} (${made.map((m) => m.code).join(', ')})`
}

/**
 * The plan for one receipt line, carried out after the receipt wrote its stock
 * (with stickers: 'caller'): stickers opened again, rolls back as themselves or
 * cut, stickers closed, new stickers made, shorts cleared.
 */
export async function applyStickersBack(tx: Tx, ctx: ApplyCtx, plan: StickerPlan) {
  const said: string[] = []
  // ── Opened again, others closed in their place (B11-2) ──
  for (const s of plan.swaps) {
    const pkg = await lockPackage(tx, s.reopen.packageId)
    const pieces = await tx.stockPackage.findMany({ where: { parentId: pkg.id, status: 'EMPTY' }, select: { id: true, code: true } })
    const closedPieces = []
    for (const piece of pieces) {
      const last = await tx.stockPackageMove.findFirst({ where: { packageId: piece.id }, orderBy: { createdAt: 'desc' }, select: { referenceType: true, qty: true } })
      if (last?.referenceType !== BY_COUNT_REF) continue
      closedPieces.push({ ...piece, qty: round3(-Number(last.qty)) })
    }
    const restore = round3(closedPieces.reduce((t, p) => t + p.qty, 0) + (pkg.status === 'EMPTY' ? s.reopen.qty - closedPieces.reduce((t, p) => t + p.qty, 0) : 0))
    for (const piece of closedPieces) {
      await tx.stockPackage.update({ where: { id: piece.id }, data: { status: 'VOID' } })
      await recordPackageMove(tx, { packageId: piece.id, type: 'VOIDED', qty: 0, balanceAfter: 0, warehouseId: ctx.line.unitStoreId, ...moveRef(ctx, REOPEN_REF), notes: `Withdrawn: ${pkg.code} was found after all, so this piece of it closed by count is put back on it`, userId: ctx.userId })
    }
    const now = round3((pkg.status === 'EMPTY' ? 0 : Number(pkg.qty)) + restore)
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'IN_STOCK', qty: now, warehouseId: ctx.line.unitStoreId } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'CORRECTED',
      qty: restore,
      balanceAfter: now,
      warehouseId: ctx.line.unitStoreId,
      ...moveRef(ctx, REOPEN_REF),
      notes: `Scanned on ${ctx.returnNumber}: it had been closed by count, so it is opened again at ${ctx.jobWorkerName} (${now} ${ctx.unit}); ${s.closeInstead.map((c) => c.code).join(', ')} closed in its place`,
      userId: ctx.userId,
      holderKind: 'VENDOR',
      holderId: ctx.line.jobWorkerId,
    })
    for (const c of s.closeInstead) await closeSticker(tx, ctx, c)
    said.push(`${pkg.code} opened again`)
  }

  // ── A wrong reprint put right: the two stickers change places (B11-2) ──
  for (const s of plan.identities) {
    const x = await lockPackage(tx, s.returned.packageId)
    const y = await lockPackage(tx, s.open.packageId)
    if (y.status !== 'IN_STOCK' || y.warehouseId !== ctx.line.unitStoreId) throw new AppError(`${y.code} is no longer at ${ctx.jobWorkerName}.`, 409, 'NOT_AT_UNIT')
    const inStore = { warehouseId: x.warehouseId, qty: round3(Number(x.qty)), grade: x.grade, rack: x.rack }
    const atUnit = { qty: round3(Number(y.qty)), grade: y.grade }
    await tx.stockPackage.update({ where: { id: y.id }, data: { warehouseId: inStore.warehouseId, qty: inStore.qty, grade: inStore.grade, rack: inStore.rack } })
    await recordPackageMove(tx, {
      packageId: y.id,
      type: 'CORRECTED',
      qty: round3(inStore.qty - atUnit.qty),
      balanceAfter: inStore.qty,
      warehouseId: ctx.line.unitStoreId,
      toWarehouseId: inStore.warehouseId,
      ...moveRef(ctx, REOPEN_REF),
      relatedPackageId: x.id,
      notes: `Came back earlier under ${x.code}'s reprint: the roll in the store labelled ${x.code} is this one — reprint ${y.code} for it`,
      userId: ctx.userId,
    })
    await tx.stockPackage.update({ where: { id: x.id }, data: { warehouseId: ctx.line.unitStoreId, qty: atUnit.qty, grade: atUnit.grade, rack: null } })
    await recordPackageMove(tx, {
      packageId: x.id,
      type: 'CORRECTED',
      qty: round3(atUnit.qty - inStore.qty),
      balanceAfter: atUnit.qty,
      warehouseId: inStore.warehouseId,
      toWarehouseId: ctx.line.unitStoreId,
      ...moveRef(ctx, REOPEN_REF),
      relatedPackageId: y.id,
      notes: `Found at ${ctx.jobWorkerName} on ${ctx.returnNumber}: the roll that came back earlier as ${x.code} was ${y.code}, so ${x.code} was still there`,
      userId: ctx.userId,
      holderKind: 'VENDOR',
      holderId: ctx.line.jobWorkerId,
    })
    // The ways out change over with them.
    const yOut = await tx.packageHandover.findFirst({ where: { packageId: y.id, toKind: 'VENDOR', status: 'IN_TRANSIT', referenceType: JOB_WORK_OUT_REF } })
    const xOut = await tx.packageHandover.findFirst({ where: { packageId: x.id, toKind: 'VENDOR', status: 'COUNTED', referenceType: JOB_WORK_OUT_REF }, orderBy: { receivedAt: 'desc' } })
    if (yOut) await tx.packageHandover.update({ where: { id: yOut.id }, data: { status: 'COUNTED', receivedQty: yOut.sentQty, receivedAt: new Date(), receivedById: ctx.userId } })
    if (xOut) await tx.packageHandover.update({ where: { id: xOut.id }, data: { status: 'IN_TRANSIT', receivedQty: null, receivedAt: null, receivedById: null } })
    said.push(`${x.code} and ${y.code} put right — reprint ${y.code}`)
  }

  // ── Scanned by mistake: its label is on another roll, still at the job worker (B11-4) ──
  for (const w of plan.wrongLabel) {
    const pkg = await lockPackage(tx, w.packageId)
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'EDITED',
      qty: 0,
      balanceAfter: round3(Number(pkg.qty)),
      warehouseId: pkg.warehouseId,
      ...moveRef(ctx, REOPEN_REF),
      notes: `Its label is on another roll (scanned by mistake on ${ctx.returnNumber}) — reprint when it comes back`,
      userId: ctx.userId,
    })
  }

  // ── Rolls back as themselves (B1, B2) ──
  for (const r of plan.rolls) {
    const pkg = await lockPackage(tx, r.packageId)
    if (pkg.status !== 'IN_STOCK' || pkg.warehouseId !== ctx.line.unitStoreId) throw new AppError(`${pkg.code} is no longer at ${ctx.jobWorkerName}.`, 409, 'NOT_AT_UNIT')
    const base = { warehouseId: ctx.line.unitStoreId, userId: ctx.userId, holderKind: 'VENDOR' as const, holderId: ctx.line.jobWorkerId }
    let balance = round3(Number(pkg.qty))
    if (r.used > 0) {
      balance = round3(balance - r.used)
      await recordPackageMove(tx, { ...base, packageId: pkg.id, type: 'CONSUMED', qty: -r.used, balanceAfter: balance, ...moveRef(ctx, BACK_REF), notes: `Used at ${ctx.jobWorkerName}: ${r.used} ${ctx.unit}, made into what came back` })
    }
    for (const [l, what] of [
      [r.loss, 'Process loss'],
      [r.damaged, 'Damaged there'],
    ] as const) {
      if (!l) continue
      balance = round3(balance - l.qty)
      await recordPackageMove(tx, { ...base, packageId: pkg.id, type: 'LOSS', qty: -l.qty, balanceAfter: Math.max(0, balance), ...moveRef(ctx, BACK_REF), lossReasonId: l.reasonId, notes: `${what} at ${ctx.jobWorkerName}: ${l.qty} ${ctx.unit}` })
    }
    const ref = r.as === 'PROCESSED' ? BACK_REF : UNUSED_REF
    const grade = r.as === 'PROCESSED' ? ctx.grade : 'A'
    const store = await tx.warehouse.findUniqueOrThrow({ where: { id: ctx.storeId }, select: { name: true } })
    if (r.whole && r.as === 'MADE_INTO' && r.used > 0 && r.back > 0) {
      // Partly used: what is left comes back unused on a child, and the box or roll itself is used up.
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: balance } })
      const child = await cutAtUnit(tx, ctx, pkg.id, r.back, 'came back unused', UNUSED_REF, 'TRANSFERRED')
      await tx.stockPackage.update({ where: { id: child.id }, data: { warehouseId: ctx.storeId, grade: 'A', rack: null } })
      await recordPackageMove(tx, { ...base, packageId: child.id, type: 'RETURNED', qty: 0, balanceAfter: child.qty, toWarehouseId: ctx.storeId, ...moveRef(ctx, UNUSED_REF), notes: `Back from ${ctx.jobWorkerName} into ${store.name}, unused, the rest of ${pkg.code}: ${child.qty} ${ctx.unit}` })
      const left = round3(balance - r.back - r.short)
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'EMPTY', qty: 0, rack: null } })
      if (left > TOL || r.short > TOL) {
        await recordPackageMove(tx, { ...base, packageId: pkg.id, type: 'CORRECTED', qty: -round3(left + r.short), balanceAfter: 0, ...moveRef(ctx, BACK_REF), notes: r.short ? `${r.short} ${ctx.unit} short, held against ${ctx.jobWorkerName} with no sticker` : `Used up at ${ctx.jobWorkerName}` })
      }
      const outward = await closeOutward(tx, ctx, pkg.id)
      if (r.short > 0) {
        await tx.packageHandover.create({
          data: { packageId: pkg.id, fromKind: 'VENDOR', fromId: ctx.line.jobWorkerId, toKind: 'STORE', toId: ctx.storeId, moId: outward?.moId ?? null, sentQty: r.short, receivedQty: 0, shortQty: r.short, excessQty: 0, settledQty: 0, status: 'COUNTED', ...moveRef(ctx, BACK_REF), sentById: ctx.userId, receivedAt: new Date(), receivedById: ctx.userId, scanned: r.scanned },
        })
      }
    } else if (r.whole) {
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: balance } })
      const outward = await closeOutward(tx, ctx, pkg.id)
      if (r.back > 0) {
        await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'IN_STOCK', qty: r.back, warehouseId: ctx.storeId, rack: null, grade } })
        await recordPackageMove(tx, {
          ...base,
          packageId: pkg.id,
          type: 'RETURNED',
          qty: round3(r.back - balance),
          balanceAfter: r.back,
          toWarehouseId: ctx.storeId,
          ...moveRef(ctx, ref),
          notes: `Back from ${ctx.jobWorkerName} into ${store.name}, ${r.as === 'PROCESSED' ? (grade === 'Q' ? 'to inspect' : 'processed') : 'unused'}: ${r.back} ${ctx.unit}${r.short ? ` — ${r.short} ${ctx.unit} short, held against ${ctx.jobWorkerName}` : ''}${r.scanned ? '' : ' (picked from the list, not scanned)'}`,
        })
      } else {
        await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'EMPTY', qty: 0, rack: null } })
        if (balance > TOL) {
          await recordPackageMove(tx, { ...base, packageId: pkg.id, type: 'CORRECTED', qty: -balance, balanceAfter: 0, ...moveRef(ctx, ref), notes: `${balance} ${ctx.unit} short, held against ${ctx.jobWorkerName} with no sticker` })
        }
      }
      // The way back: what was measured, scanned or picked (B12-3), and the short held against the job worker (B2).
      {
        await tx.packageHandover.create({
          data: {
            packageId: pkg.id,
            fromKind: 'VENDOR',
            fromId: ctx.line.jobWorkerId,
            toKind: 'STORE',
            toId: ctx.storeId,
            moId: outward?.moId ?? null,
            sentQty: round3(r.back + r.short),
            receivedQty: r.back,
            shortQty: r.short,
            excessQty: 0,
            settledQty: 0,
            status: 'COUNTED',
            ...moveRef(ctx, ref),
            sentById: ctx.userId,
            receivedAt: new Date(),
            receivedById: ctx.userId,
            scanned: r.scanned,
          },
        })
      }
    } else if (r.back > 0) {
      // Part back: a child sticker comes back; the rest stays at the job worker on this one.
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: balance } })
      const child = await cutAtUnit(tx, ctx, pkg.id, r.back, r.as === 'PROCESSED' ? 'came back' : 'came back unused', ref, 'TRANSFERRED')
      await tx.stockPackage.update({ where: { id: child.id }, data: { warehouseId: ctx.storeId, grade, rack: null } })
      await recordPackageMove(tx, {
        ...base,
        packageId: child.id,
        type: 'RETURNED',
        qty: 0,
        balanceAfter: child.qty,
        toWarehouseId: ctx.storeId,
        ...moveRef(ctx, ref),
        notes: `Back from ${ctx.jobWorkerName} into ${store.name}, part of ${pkg.code}${r.as === 'UNUSED' ? ', unused' : grade === 'Q' ? ', to inspect' : ''}: ${child.qty} ${ctx.unit}`,
      })
      // Scanned or picked from the list (B12-3), on the part that came back.
      await tx.packageHandover.create({
        data: { packageId: child.id, fromKind: 'VENDOR', fromId: ctx.line.jobWorkerId, toKind: 'STORE', toId: ctx.storeId, sentQty: child.qty, receivedQty: child.qty, shortQty: 0, excessQty: 0, settledQty: 0, status: 'COUNTED', ...moveRef(ctx, ref), sentById: ctx.userId, receivedAt: new Date(), receivedById: ctx.userId, scanned: r.scanned },
      })
    } else {
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: balance } })
    }
    said.push(pkg.code)
  }

  // ── Stickers closed: by count, or what happened (B11-2, B11-6) ──
  for (const c of plan.closures) await closeSticker(tx, ctx, c)

  // ── New stickers: by count, and what rolls were made into (B11-5, B1); joined rolls once every receipt is in ──
  const now = plan.newRolls.filter((n) => !n.later)
  if (now.length) said.push(await makeNewRolls(tx, ctx, now, plan))

  // ── Short held, cleared: a later receipt, process loss or a write-off (B12-2) ──
  for (const sc of plan.shortCleared) {
    await clearShortHeld(tx, ctx, sc)
    said.push(`${sc.qty} ${ctx.unit} short cleared (${sc.as === 'BY_COUNT' ? 'came back' : sc.as === 'LOSS' ? 'process loss' : 'lost'})`)
  }
  return said
}

/**
 * Short held with no sticker, cleared (B12-2): came back by count, process loss, lost, or sent on to another
 * job worker by count — against the hand-overs back that held it, oldest first, on this line's own challan.
 */
async function clearShortHeld(tx: Tx, ctx: ApplyCtx, sc: { qty: number; as: 'BY_COUNT' | 'LOSS' | 'LOST' | 'SENT_ON'; reasonId: string | null }) {
  let left = sc.qty
  const held0 = await tx.packageHandover.findMany({
    where: { packageId: { in: [...ctx.line.rolls.keys()] }, status: 'COUNTED', referenceType: { in: [BACK_REF, UNUSED_REF] }, shortQty: { gt: 0 } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, packageId: true, shortQty: true, settledQty: true, referenceId: true },
  })
  // Only shorts this line's own challan held, less what was cleared for this challan: the same roll
  // sent again (rework, or to another job worker) may be short on another challan too.
  const clears = await tx.packageHandover.findMany({
    where: { packageId: { in: held0.map((h) => h.packageId) }, status: 'COUNTED', referenceType: SHORT_CLEARED_REF },
    select: { packageId: true, referenceId: true, settledQty: true },
  })
  const owner = await challansOfDocs(tx, [...held0, ...clears].map((h) => h.referenceId).filter((x): x is string => !!x))
  const ours = (ref: string | null) => !ref || owner.get(ref)?.has(ctx.line.challanId) === true
  const held = held0.filter((h) => ours(h.referenceId))
  const clearedOf = new Map<string, number>()
  for (const c of clears.filter((x) => ours(x.referenceId))) clearedOf.set(c.packageId, round3((clearedOf.get(c.packageId) ?? 0) + Number(c.settledQty)))
  for (const h of held) {
    if (left <= TOL) break
    const open = round3(Number(h.shortQty) - Number(h.settledQty) - (clearedOf.get(h.packageId) ?? 0))
    if (open <= TOL) continue
    const t = round3(Math.min(open, left))
    clearedOf.set(h.packageId, round3((clearedOf.get(h.packageId) ?? 0) + t))
    await tx.packageHandover.create({
      data: {
        packageId: h.packageId,
        fromKind: 'VENDOR',
        fromId: ctx.line.jobWorkerId,
        toKind: 'STORE',
        toId: ctx.storeId,
        sentQty: 0,
        receivedQty: sc.as === 'BY_COUNT' ? t : 0,
        settledQty: t,
        lossReasonId: sc.reasonId,
        status: 'COUNTED',
        referenceType: SHORT_CLEARED_REF,
        referenceId: ctx.returnId,
        referenceNumber: ctx.returnNumber,
        sentById: ctx.userId,
        receivedAt: new Date(),
        receivedById: ctx.userId,
      },
    })
    left = round3(left - t)
  }
  if (left > TOL) throw new AppError(`Only ${round3(sc.qty - left)} was held short on ${lineLabel(ctx.line)}.`, 409, 'OVER_SHORT')
}

/**
 * A receipt cancelled: every sticker it moved goes back as it was — opened
 * again at the job worker, pieces it cut put back on their sticker, grades
 * back, stickers it closed reopened, shorts it held or cleared undone, links
 * reversed (B6). Refused once one of them has moved since. The stickers it made
 * (by count, made into) are withdrawn by the receipt's cancel (withdrawStickers).
 */
export async function undoStickersBack(tx: Tx, a: { returnId: string; returnNumber: string; userId: string | null; refs?: string[] }) {
  const moves = await tx.stockPackageMove.findMany({
    // Not the stickers the receipt made, withdrawn by its cancel just before (withdrawStickers): those stay withdrawn.
    where: { referenceId: a.returnId, referenceType: { in: a.refs ?? RECEIPT_REFS }, NOT: { type: 'VOIDED', referenceType: BACK_REF } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, packageId: true, type: true, qty: true, warehouseId: true, relatedPackageId: true, createdAt: true },
  })
  const handed = await tx.packageHandover.findMany({ where: { referenceId: a.returnId, referenceType: { in: [BACK_REF, UNUSED_REF, SHORT_CLEARED_REF] }, status: 'COUNTED' }, select: { id: true } })
  if (!moves.length && !handed.length) return 0
  // Pieces this receipt cut at the job worker (part back, part closed): withdrawn, their quantity back on the sticker.
  const cutIds = new Set(moves.filter((m) => (m.type === 'TRANSFERRED' || m.type === 'SPLIT') && m.relatedPackageId && Number(m.qty) < 0).map((m) => m.relatedPackageId!))
  const touched = [...new Set([...moves.map((m) => m.packageId), ...cutIds])]
  const first = moves[0]?.createdAt ?? new Date()
  // Anything since that is not this receipt's: refused — except what was itself undone since (a later receipt, inspection or challan cancelled).
  const since = await tx.stockPackageMove.findMany({
    where: { packageId: { in: touched }, createdAt: { gt: moves[moves.length - 1]?.createdAt ?? first }, NOT: { referenceId: a.returnId } },
    orderBy: { createdAt: 'asc' },
    select: { referenceId: true, referenceNumber: true, package: { select: { code: true } } },
  })
  const docs = [...new Set(since.map((m) => m.referenceId).filter((x): x is string => !!x))]
  const undone = new Set(
    docs.length
      ? [
          ...(await tx.jobWorkInspection.findMany({ where: { id: { in: docs }, cancelledAt: { not: null } }, select: { id: true } })).map((x) => x.id),
          ...(await tx.jobWorkChallan.findMany({ where: { id: { in: docs }, status: 'CANCELLED' }, select: { id: true } })).map((x) => x.id),
          ...(await tx.jobWorkReturn.findMany({ where: { id: { in: docs }, cancelledAt: { not: null } }, select: { id: true } })).map((x) => x.id),
        ]
      : [],
  )
  const later = since.find((m) => !m.referenceId || !undone.has(m.referenceId))
  if (later) throw new AppError(`${later.package.code} has moved since this receipt${later.referenceNumber ? ` (${later.referenceNumber})` : ''}, so it cannot be cancelled. Undo that first.`, 409, 'ROLL_MOVED_SINCE')
  // The grade each went out with (the roll on its challan), for what comes back to the job worker.
  const rolls = await tx.jobWorkChallanRoll.findMany({ where: { packageId: { in: touched } }, select: { packageId: true, grade: true, line: { select: { challan: { select: { toWarehouseId: true } } } } } })
  const sentGrade = new Map(rolls.map((r) => [r.packageId!, r.grade]))
  const sentTo = new Set(rolls.map((r) => `${r.packageId}:${r.line.challan.toWarehouseId}`))
  for (const id of cutIds) {
    const piece = await lockPackage(tx, id)
    await tx.stockPackage.update({ where: { id }, data: { status: 'VOID', qty: 0, rack: null } })
    await recordPackageMove(tx, { packageId: id, type: 'VOIDED', qty: round3(-Number(piece.qty)), balanceAfter: 0, warehouseId: piece.warehouseId, referenceType: CANCELLED_REF, referenceId: a.returnId, referenceNumber: a.returnNumber, notes: `${a.returnNumber} cancelled: this piece goes back on the sticker it was cut from`, userId: a.userId })
  }
  // Grades before an identity swap: each one took the other's place, so the one going back to our store takes the other's grade now (one going back to the job worker takes the grade it was sent with, below).
  const gradeBefore = new Map<string, string>()
  for (const m of moves.filter((x) => x.type === 'CORRECTED' && x.relatedPackageId && touched.includes(x.relatedPackageId))) {
    const other = await tx.stockPackage.findUnique({ where: { id: m.relatedPackageId! }, select: { grade: true } })
    if (other && !gradeBefore.has(m.packageId)) gradeBefore.set(m.packageId, other.grade)
  }
  for (const id of touched.filter((x) => !cutIds.has(x))) {
    const mine = moves.filter((m) => m.packageId === id)
    const pkg = await lockPackage(tx, id)
    if (pkg.status === 'VOID' && !mine.some((m) => m.type === 'VOIDED')) continue
    const before = round3(Number(pkg.status === 'VOID' ? 0 : pkg.qty) - mine.reduce((t, m) => t + Number(m.qty), 0))
    const where = mine[0].warehouseId
    const backOut = sentTo.has(`${id}:${where}`)
    const grade = backOut ? (sentGrade.get(id) ?? 'A') : (gradeBefore.get(id) ?? (where === pkg.warehouseId ? pkg.grade : (sentGrade.get(id) ?? 'A')))
    await tx.stockPackage.update({ where: { id }, data: { status: before > TOL ? 'IN_STOCK' : 'EMPTY', qty: Math.max(0, before), warehouseId: where, rack: null, grade } })
    await recordPackageMove(tx, {
      packageId: id,
      type: 'CORRECTED',
      qty: round3(before - Number(pkg.qty)),
      balanceAfter: Math.max(0, before),
      warehouseId: pkg.warehouseId,
      toWarehouseId: where,
      referenceType: CANCELLED_REF,
      referenceId: a.returnId,
      referenceNumber: a.returnNumber,
      notes: `${a.returnNumber} cancelled: back as it was before it (${Math.max(0, before)})`,
      userId: a.userId,
    })
    // The way out, closed by this receipt, is open again while the sticker is back at the job worker.
    if (before > TOL) {
      const outward = await tx.packageHandover.findFirst({ where: { packageId: id, toKind: 'VENDOR', status: 'COUNTED', referenceType: JOB_WORK_OUT_REF, receivedAt: { gte: new Date(first.getTime() - 1000) } }, orderBy: { receivedAt: 'desc' } })
      if (outward) await tx.packageHandover.update({ where: { id: outward.id }, data: { status: 'IN_TRANSIT', receivedQty: null, receivedAt: null, receivedById: null } })
    }
  }
  await tx.packageHandover.updateMany({ where: { id: { in: handed.map((h) => h.id) } }, data: { status: 'CANCELLED' } })
  await tx.traceLink.updateMany({ where: { eventId: { startsWith: `${a.returnId}:` }, reversedAt: null }, data: { reversedAt: new Date() } })
  return touched.length
}
