import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { nextDocumentNumber } from '../../lib/docNumber'
import { balancesOf, postEvent, reverseEvent, sizeBalancesOf, type Move } from '../wip.service'
import { isCheck } from '../route.service'
import { openMo, recordWork, stepOf, syncChallans, vendorReturn, vendorReturnSchema, workSchema } from '../floor.service'
import { bundleWhere } from './bundleScan'
import { captureFields, captureOf } from './floorCapture'
import { lossReasonField } from './floorReasons'
import { processDataField } from './processData'
import { reverseLinks, writeLinks } from './traceLinks.service'
import { FLOOR_LIVE } from '../jobWork/floorOrders'
import { splitLetter } from '@ld-erp/shared'
import { intoBundlesOf } from '../sizeChanges.service'

type Tx = Prisma.TransactionClient

/*
 * Wash lots (docs/16 R25, R26, §4.0, Phase 5). A lot groups one order's
 * bundles washed together. Each bundle keeps its own sticker through the wash
 * (owner, 12 Dec 2026), so a lot is closed bundle by bundle: what came out of
 * each, and what was damaged, rejected (shade-off) or short on it, through the
 * floor's own Record work, or a unit's return when the wash is outside.
 *
 * Only when the washer mixed the bundles, and with a reason, are the pieces
 * re-bundled: one REGROUP event moves them, size by size, into new bundles
 * made out of the lot, and the work is recorded on those. A lot writes no
 * pieces of its own: its start writes the bundle → lot links, its close the
 * floor events (with the lot's id) and, when re-bundled, the lot → bundle links.
 */

const pcs = z.number().int('Pieces are whole numbers').min(0, 'Pieces cannot be less than nothing').max(1_000_000)
const clientKey = z.string().trim().min(8).max(80).optional().nullable()
const reasonText = z.string().trim().min(5, 'Say why, in a few words').max(500)
const note = z.string().trim().max(1000).optional().nullable()
const UOM = 'pcs'
/** Links from a bundle into its lot, and from a lot into a bundle made out of it. */
const INTO_LOT = 'WASH_LOT'
const OUT_OF_LOT = 'REGROUP'
/** A bundle split from another (R24), as tools/backfill-trace-links.ts writes it. */
const SPLIT_LINK = 'BUNDLE_SPLIT'

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`
/** A fabric lot as compared: "l-12 " and "L-12" are one lot; none recorded is a lot of its own. */
const lotKey = (lotNo: string | null | undefined) => (lotNo ?? '').trim().toUpperCase()
const lotWords = (lotNo: string | null | undefined) => (lotNo?.trim() ? `lot ${lotNo.trim()}` : 'no lot recorded')

// ─── Start ─────────────────────────────────────────────────────

export const startSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  stepId: z.string().min(1, 'Say which step washes them'),
  bundleIds: z.array(z.string().min(1)).min(1, 'Scan the bundles going into the wash').max(500),
  recipe: z.string().trim().max(120).optional().nullable(),
  notes: note,
  clientKey,
})

/** The lots a bundle is in that are still open (started, or washed and not closed). */
async function openLotsOf(tx: Tx, codes: string[]) {
  const links = await tx.traceLink.findMany({ where: { parentKind: 'BUNDLE', parentCode: { in: codes }, childKind: 'WASH_LOT', reversedAt: null }, select: { parentCode: true, childCode: true } })
  const lots = await tx.washLot.findMany({ where: { code: { in: [...new Set(links.map((l) => l.childCode))] }, status: { in: ['OPEN', 'WASHED'] } }, select: { code: true } })
  const open = new Set(lots.map((l) => l.code))
  return new Map(links.filter((l) => open.has(l.childCode)).map((l) => [l.parentCode, l.childCode]))
}

/**
 * Starts a wash lot (R25): the scanned bundles, all of one order, each with
 * pieces in hand at the washing step (on our floor, or held by one wash unit).
 * Nothing moves: the lot and its bundle → lot links are written, with the
 * pieces each bundle holds there.
 */
export async function startWashLot(tx: Tx, moId: string, d: z.infer<typeof startSchema>, userId: string) {
  const mo = await openMo(tx, moId)
  if (d.clientKey) {
    const dup = await tx.washLot.findUnique({ where: { clientKey: d.clientKey } })
    if (dup) return { lot: dup, duplicate: true }
  }
  const step = stepOf(mo, d.stepId)
  const op = await tx.mOStep.findUniqueOrThrow({ where: { id: step.id }, select: { contractorId: true, operation: { select: { name: true, worksInLots: true } } } })
  if (step.kind === 'CUTTING' || isCheck(step)) throw new AppError(`${step.name} does not wash: a wash lot is started at a washing step.`, 400, 'NOT_A_LOT_STEP')
  if (!op.operation.worksInLots) {
    throw new AppError(`${step.name} does not work in lots. Tick "Bundles go through it in lots" on ${op.operation.name} in Masters → Processes first.`, 400, 'NOT_A_LOT_STEP')
  }
  const ids = [...new Set(d.bundleIds)]
  const bundles = await tx.productionBundle.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, moId: true, mo: { select: { moNumber: true } } } })
  if (bundles.length !== ids.length) throw new AppError('One of those bundles was not found.', 404, 'NOT_FOUND')
  // One order's bundles only (E22).
  const other = bundles.find((b) => b.moId !== moId)
  if (other) throw new AppError(`${other.code} is on ${other.mo.moNumber}, not ${mo.moNumber}: a wash lot holds one order's bundles.`, 400, 'OTHER_ORDER')
  const inLot = await openLotsOf(tx, bundles.map((b) => b.code))
  const taken = bundles.find((b) => inLot.has(b.code))
  if (taken) throw new AppError(`${taken.code} is already in ${inLot.get(taken.code)}, which is not closed yet.`, 409, 'IN_ANOTHER_LOT')

  // Where each bundle's pieces are at the washing step: in hand on our floor, or with a unit.
  const held = (await balancesOf(tx, moId)).filter((r) => r.stepId === step.id && r.bucket === 'WIP' && r.qty > 0)
  const places = new Map<string, { vendorId: string | null; qty: number }>()
  for (const b of bundles) {
    const here = held.filter((r) => r.bundleId === b.id)
    if (!here.length) {
      const where = await bundleWhere(tx, b.code)
      throw new AppError(`${where?.where ?? `${b.code} has nothing at ${step.name}.`} Only bundles in hand at ${step.name} go into a wash lot.`, 409, 'NOT_HERE')
    }
    if (new Set(here.map((r) => r.vendorId ?? '')).size > 1) throw new AppError(`${b.code} is partly on our floor and partly at a unit: put it in a lot where all of it is.`, 409, 'SPLIT_PLACES')
    places.set(b.id, { vendorId: here[0].vendorId ?? null, qty: here.reduce((s, r) => s + r.qty, 0) })
  }
  const vendors = new Set([...places.values()].map((p) => p.vendorId ?? ''))
  if (vendors.size > 1) throw new AppError('Some of those bundles are on our floor and some at a wash unit, or at two units: a lot is washed in one place.', 409, 'TWO_PLACES')
  const vendorId = [...places.values()][0].vendorId

  const code = await nextDocumentNumber(tx, 'WL')
  const lot = await tx.washLot.create({
    data: {
      code,
      moId,
      stepId: step.id,
      vendorId,
      contractorId: d.contractorId ?? op.contractorId ?? null,
      recipe: d.recipe ?? null,
      notes: d.notes ?? null,
      createdById: userId,
      clientKey: d.clientKey ?? null,
    },
  })
  await writeLinks(
    tx,
    bundles.map((b) => ({ parentKind: 'BUNDLE' as const, parentCode: b.code, childKind: 'WASH_LOT' as const, childCode: code, qty: places.get(b.id)!.qty, uom: UOM, eventType: INTO_LOT, eventId: lot.id })),
  )
  return { lot, duplicate: false, pieces: [...places.values()].reduce((s, p) => s + p.qty, 0), bundles: bundles.length }
}

/** The lot, with its bundles and what each holds now where the lot is washed. */
export async function lotWithBundles(tx: Tx, lotId: string) {
  const lot = await tx.washLot.findUnique({ where: { id: lotId }, include: { step: { select: { id: true, name: true } }, vendor: { select: { id: true, name: true } }, mo: { select: { moNumber: true } } } })
  if (!lot) throw new AppError('Wash lot not found', 404, 'NOT_FOUND')
  const links = await tx.traceLink.findMany({ where: { parentKind: 'BUNDLE', childKind: 'WASH_LOT', childCode: lot.code, eventType: INTO_LOT, reversedAt: null }, select: { parentCode: true, qty: true } })
  const bundles = await tx.productionBundle.findMany({
    where: { moId: lot.moId, code: { in: links.map((l) => l.parentCode) } },
    select: { id: true, code: true, bundleNo: true, moLineId: true, sizeId: true, cuttingOrderId: true, qty: true, cuttingOrder: { select: { bundleSize: true, lotNo: true } } },
    orderBy: { bundleNo: 'asc' },
  })
  const inOf = new Map(links.map((l) => [l.parentCode, Number(l.qty)]))
  const held = (await balancesOf(tx, lot.moId)).filter((r) => r.stepId === lot.stepId && r.bucket === 'WIP' && (r.vendorId ?? null) === lot.vendorId)
  return {
    lot,
    bundles: bundles.map((b) => ({ ...b, in: inOf.get(b.code) ?? 0, now: held.filter((r) => r.bundleId === b.id).reduce((s, r) => s + r.qty, 0) })),
  }
}

/** Washed: the lot is out of the machine and waits to be counted out. */
export async function markWashed(tx: Tx, lotId: string) {
  const lot = await tx.washLot.findUnique({ where: { id: lotId } })
  if (!lot) throw new AppError('Wash lot not found', 404, 'NOT_FOUND')
  if (lot.status !== 'OPEN') throw new AppError(`${lot.code} is ${lot.status.toLowerCase()}.`, 409, 'NOT_OPEN')
  return tx.washLot.update({ where: { id: lot.id }, data: { status: 'WASHED', washedAt: new Date() } })
}

// ─── Close ─────────────────────────────────────────────────────

const lossLine = {
  damaged: pcs.default(0),
  rejected: pcs.default(0),
  /** Not there when counted out. At a unit, lost there: chargeable to it, as damaged at the unit. */
  short: pcs.default(0),
  damagedReasonId: lossReasonField,
  rejectedReasonId: lossReasonField,
  shortReasonId: lossReasonField,
}

export const closeSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23); the process's own fields (R31).
  ...captureFields,
  ...processDataField,
  /** Each bundle counted out under its own code (the usual way, §4.0). */
  lines: z.array(z.object({ bundleId: z.string().min(1), out: pcs.default(0), ...lossLine })).default([]),
  /** The washer mixed the bundles: counted out size by size, into new bundles. */
  mixed: z
    .object({
      reason: reasonText,
      /** One row per colour line, size and fabric lot: bundles of different fabric lots are never merged (G6). */
      sizes: z.array(z.object({ moLineId: z.string().min(1), sizeId: z.string().min(1), lotNo: z.string().trim().max(60).nullish(), out: pcs.default(0), ...lossLine })).min(1),
    })
    .optional()
    .nullable(),
  /** Words on what was wrong, when the master has no loss reasons yet. */
  reason: z.string().trim().max(500).optional().nullable(),
  theirChallanNo: z.string().trim().max(60).optional().nullable(),
  /** At a unit charged by the kg: what the pieces out and rejected weighed as they came back. */
  weightKg: z.number().positive('The weight is more than nothing').max(1_000_000).optional().nullable(),
  personName: z.string().trim().max(120).optional().nullable(),
  eventDate: z.coerce.date().optional(),
  notes: note,
  clientKey,
})
type CloseInput = z.infer<typeof closeSchema>
type Loss = { damaged: number; rejected: number; short: number; damagedReasonId?: string | null; rejectedReasonId?: string | null; shortReasonId?: string | null }

/** "9 out, 1 damaged, 1 short". */
const accounted = (l: { out: number } & Loss) =>
  [l.out && `${l.out} out`, l.damaged && `${l.damaged} damaged`, l.rejected && `${l.rejected} rejected`, l.short && `${l.short} short`].filter(Boolean).join(', ') || 'nothing'

/**
 * Closes a wash lot (R26): every piece in it accounted for, as out, damaged,
 * rejected or short, each loss with its reason. Bundle by bundle, under their
 * own codes; or, when the washer mixed them, size by size into new bundles.
 */
export async function closeWashLot(tx: Tx, lotId: string, d: CloseInput, userId: string) {
  const head = await tx.washLot.findUnique({ where: { id: lotId }, select: { moId: true } })
  if (!head) throw new AppError('Wash lot not found', 404, 'NOT_FOUND')
  await openMo(tx, head.moId)
  const { lot, bundles } = await lotWithBundles(tx, lotId)
  if (lot.status === 'CLOSED') {
    if (d.clientKey && (await tx.wipEvent.findUnique({ where: { clientKey: `${d.clientKey}:work` } }))) return { lot, duplicate: true, made: [] as string[] }
    throw new AppError(`${lot.code} is already closed.`, 409, 'ALREADY_CLOSED')
  }
  if (lot.status === 'CANCELLED') throw new AppError(`${lot.code} was cancelled.`, 409, 'CANCELLED')
  const live = bundles.filter((b) => b.now > 0)
  if (!live.length) throw new AppError(`Nothing of ${lot.code} is still at ${lot.step.name}${lot.vendor ? ` with ${lot.vendor.name}` : ''}.`, 409, 'NOTHING_LEFT')

  let workLines: Array<{ bundleId: string; out: number } & Loss>
  let made: Array<{ id: string; code: string }> = []
  let regroupId: string | null = null
  if (d.mixed) {
    const r = await regroup(tx, lot, live, d.mixed, userId, d.clientKey)
    workLines = r.lines
    made = r.made
    regroupId = r.eventId
  } else {
    workLines = byBundleLines(live, d.lines)
  }

  // The work, through the floor's own services: on our floor, Record work; at a unit, its return.
  const capture = captureOf(d)
  const common = { ...capture, contractorId: d.contractorId ?? undefined, data: d.data ?? undefined, reason: d.reason ?? null, personName: d.personName ?? null, eventDate: d.eventDate, notes: d.notes ?? null, clientKey: d.clientKey ? `${d.clientKey}:work` : undefined }
  const out = lot.vendorId
    ? await vendorReturn(
        tx,
        await unitOrder(tx, lot),
        vendorReturnSchema.parse({
          ...common,
          theirChallanNo: d.theirChallanNo ?? null,
          weightKg: d.weightKg ?? null,
          lines: workLines.flatMap((l) => [
            {
              bundleId: l.bundleId,
              accepted: l.out,
              rejected: l.rejected,
              rejectedReasonId: l.rejected ? l.rejectedReasonId : null,
              damaged: l.damaged,
              damagedReasonId: l.damaged ? l.damagedReasonId : null,
            },
            // Lost at the unit is damaged at the unit, chargeable to it: a line of its own, with its own reason.
            ...(l.short ? [{ bundleId: l.bundleId, accepted: 0, rejected: 0, damaged: l.short, damagedReasonId: l.shortReasonId ?? null }] : []),
          ]),
        }),
        userId,
      )
    : await recordWork(
        tx,
        lot.moId,
        lot.stepId,
        workSchema.parse({
          ...common,
          lines: workLines.map((l) => ({
            bundleId: l.bundleId,
            done: l.out,
            damaged: l.damaged,
            rejected: l.rejected,
            short: l.short,
            damagedReasonId: l.damagedReasonId ?? null,
            rejectedReasonId: l.rejectedReasonId ?? null,
            shortReasonId: l.shortReasonId ?? null,
          })),
        }),
        userId,
      )
  const eventId = (out as { event?: { id: string } }).event?.id
  if (eventId) await tx.wipEvent.update({ where: { id: eventId }, data: { washLotId: lot.id } })
  const closed = await tx.washLot.update({
    where: { id: lot.id },
    data: { status: 'CLOSED', closedAt: new Date(), washedAt: lot.washedAt ?? new Date(), regroupReason: d.mixed?.reason ?? null },
  })
  return { lot: closed, duplicate: false, made: made.map((b) => b.code), madeIds: made.map((b) => b.id), regroupId, totals: totalsOf(workLines) }
}

function totalsOf(lines: Array<{ out: number } & Loss>) {
  return lines.reduce((t, l) => ({ out: t.out + l.out, damaged: t.damaged + l.damaged, rejected: t.rejected + l.rejected, short: t.short + l.short }), { out: 0, damaged: 0, rejected: 0, short: 0 })
}

/** Bundle by bundle (§4.0): each one's pieces all accounted for. */
function byBundleLines(live: Array<{ id: string; code: string; now: number }>, lines: CloseInput['lines']) {
  const sum = new Map<string, { bundleId: string; out: number } & Loss>()
  for (const l of lines) {
    const s = sum.get(l.bundleId) ?? { bundleId: l.bundleId, out: 0, damaged: 0, rejected: 0, short: 0 }
    sum.set(l.bundleId, {
      ...s,
      out: s.out + l.out,
      damaged: s.damaged + l.damaged,
      rejected: s.rejected + l.rejected,
      short: s.short + l.short,
      damagedReasonId: l.damaged ? l.damagedReasonId : s.damagedReasonId,
      rejectedReasonId: l.rejected ? l.rejectedReasonId : s.rejectedReasonId,
      shortReasonId: l.short ? l.shortReasonId : s.shortReasonId,
    })
  }
  const stray = [...sum.keys()].find((id) => !live.some((b) => b.id === id))
  if (stray) throw new AppError('One of those bundles is not in this lot, or has nothing left in it.', 400, 'NOT_IN_LOT')
  for (const b of live) {
    const l = sum.get(b.id) ?? { bundleId: b.id, out: 0, damaged: 0, rejected: 0, short: 0 }
    const total = l.out + l.damaged + l.rejected + l.short
    if (total !== b.now) {
      throw new AppError(
        `${b.code}: ${plural(b.now, 'piece')} in the wash, but ${total} accounted for (${accounted(l)}). Every piece comes out, or is damaged, rejected or short.`,
        400,
        total > b.now ? 'MORE_THAN_IN' : 'NOT_ACCOUNTED',
      )
    }
  }
  return live.map((b) => sum.get(b.id)!).filter(Boolean)
}

/** The unit's live floor job work order at the washing step (in progress or open, as main counts it): its return is recorded on it. */
async function unitOrder(tx: Tx, lot: { moId: string; stepId: string; vendorId: string | null; code: string }) {
  const j = await tx.jobWorkOrder.findFirst({ where: { moId: lot.moId, stepId: lot.stepId, vendorId: lot.vendorId!, status: { in: [...FLOOR_LIVE] } }, select: { id: true } })
  if (!j) throw new AppError(`${lot.code}: the unit's job work order for this step is not open, so what came back cannot be recorded on it.`, 409, 'NO_OPEN_ORDER')
  return j.id
}

/**
 * The washer mixed the bundles (§4.0, §4.2): size by size, every piece in the
 * lot is moved into new bundles made out of the lot (one REGROUP event at the
 * wash place), in bundles of the order's bundle size by what came out; a
 * size's losses sit on its last new bundle. Returns the work to record on them.
 */
async function regroup(
  tx: Tx,
  lot: { id: string; code: string; moId: string; stepId: string; vendorId: string | null; mo: { moNumber: string } },
  live: Array<{ id: string; code: string; moLineId: string; sizeId: string | null; cuttingOrderId: string; qty: number; cuttingOrder: { bundleSize: number | null; lotNo: string | null }; now: number }>,
  mixed: NonNullable<CloseInput['mixed']>,
  userId: string,
  key: string | null | undefined,
) {
  // What each bundle holds in the wash, size by size (a bundle can hold two sizes since a size change).
  const bySize = await sizeBalancesOf(tx, live.map((b) => b.id))
  const placeKey = (bundleId: string) => `${lot.stepId}|${lot.vendorId ?? ''}|WIP|${bundleId}|`
  // One group per colour line, size and fabric lot (G6): bundles of different fabric lots are never merged, and each
  // new bundle takes a cutting of its own lot.
  const inBySize = new Map<string, { moLineId: string; sizeId: string; lotNo: string | null; qty: number; givers: Array<{ bundleId: string; qty: number }>; cuttingOrderId: string; bundleSize: number }>()
  for (const b of live) {
    const sizes = bySize.get(placeKey(b.id)) ?? new Map<string | null, number>([[b.sizeId, b.now]])
    for (const [sizeId, qty] of sizes) {
      if (!qty || !sizeId) continue
      const k = `${b.moLineId}|${sizeId}|${lotKey(b.cuttingOrder.lotNo)}`
      const row = inBySize.get(k) ?? { moLineId: b.moLineId, sizeId, lotNo: b.cuttingOrder.lotNo?.trim() || null, qty: 0, givers: [], cuttingOrderId: b.cuttingOrderId, bundleSize: b.cuttingOrder.bundleSize ?? b.qty }
      row.qty += qty
      row.givers.push({ bundleId: b.id, qty })
      row.bundleSize = Math.max(row.bundleSize, b.cuttingOrder.bundleSize ?? 0)
      inBySize.set(k, row)
    }
  }
  const sizeNames = new Map((await tx.size.findMany({ where: { id: { in: [...inBySize.values()].map((r) => r.sizeId) } }, select: { id: true, code: true } })).map((s) => [s.id, s.code]))
  const given = new Map<string, (typeof mixed.sizes)[number]>()
  for (const s of mixed.sizes) {
    const same = [...inBySize.entries()].filter(([, r]) => r.moLineId === s.moLineId && r.sizeId === s.sizeId)
    if (!same.length) throw new AppError('A size was given that is not in this lot: sizes do not change in a wash.', 400, 'SIZE_NOT_IN_LOT')
    if (s.lotNo === undefined && same.length > 1) {
      throw new AppError(
        `Size ${sizeNames.get(s.sizeId) ?? ''}: its pieces come from ${same.map(([, r]) => lotWords(r.lotNo)).join(' and ')}. Bundles of different fabric lots are never merged: count each lot on its own row.`,
        400,
        'LOTS_APART',
      )
    }
    const k = s.lotNo === undefined ? same[0][0] : `${s.moLineId}|${s.sizeId}|${lotKey(s.lotNo)}`
    if (!inBySize.has(k)) throw new AppError(`Size ${sizeNames.get(s.sizeId) ?? ''}: nothing of ${lotWords(s.lotNo)} is in this lot.`, 400, 'LOT_NOT_IN_LOT')
    given.set(k, s)
  }
  // Per size: in = out + damaged + rejected + short (R26, E23).
  for (const [k, row] of inBySize) {
    const s = given.get(k) ?? { out: 0, damaged: 0, rejected: 0, short: 0 }
    const total = s.out + s.damaged + s.rejected + s.short
    if (total !== row.qty) {
      throw new AppError(
        `Size ${sizeNames.get(row.sizeId) ?? ''}${[...inBySize.values()].filter((r) => r.moLineId === row.moLineId && r.sizeId === row.sizeId).length > 1 ? `, ${lotWords(row.lotNo)}` : ''}: ${plural(row.qty, 'piece')} went into the wash, but ${total} accounted for (${accounted(s)}). ${total > row.qty ? 'More cannot come out than went in.' : 'Every piece comes out, or is damaged, rejected or short.'}`,
        400,
        total > row.qty ? 'MORE_THAN_IN' : 'NOT_ACCOUNTED',
      )
    }
  }

  // New bundles, numbered on from the order's last.
  let next = ((await tx.productionBundle.aggregate({ where: { moId: lot.moId }, _max: { bundleNo: true } }))._max.bundleNo ?? 0) + 1
  const made: Array<{ id: string; code: string }> = []
  const moves: Move[] = []
  const lines: Array<{ bundleId: string; out: number } & Loss> = []
  const links: Array<{ code: string; qty: number }> = []
  for (const [k, row] of inBySize) {
    const s = given.get(k)!
    const loss = s.damaged + s.rejected + s.short
    // Bundles of the order's size by what comes out; the losses go on the last of them.
    const size = Math.max(1, row.bundleSize)
    const chunks: number[] = []
    for (let left = s.out; left > 0; left -= size) chunks.push(Math.min(size, left))
    if (!chunks.length) chunks.push(0)
    for (let i = 0; i < chunks.length; i++) {
      const last = i === chunks.length - 1
      const holds = chunks[i] + (last ? loss : 0)
      const b = await tx.productionBundle.create({
        data: { code: `${lot.mo.moNumber}-B${String(next).padStart(3, '0')}`, bundleNo: next, moId: lot.moId, moLineId: row.moLineId, cuttingOrderId: row.cuttingOrderId, sizeId: row.sizeId, qty: chunks[i], washLotId: lot.id },
        select: { id: true, code: true },
      })
      next++
      made.push(b)
      moves.push({ stepId: lot.stepId, bundleId: b.id, bucket: 'WIP', qty: holds, vendorId: lot.vendorId, sizeId: row.sizeId })
      links.push({ code: b.code, qty: holds })
      lines.push(
        last
          ? { bundleId: b.id, out: chunks[i], damaged: s.damaged, rejected: s.rejected, short: s.short, damagedReasonId: s.damagedReasonId, rejectedReasonId: s.rejectedReasonId, shortReasonId: s.shortReasonId }
          : { bundleId: b.id, out: chunks[i], damaged: 0, rejected: 0, short: 0 },
      )
    }
    for (const g of row.givers) moves.push({ stepId: lot.stepId, bundleId: g.bundleId, bucket: 'WIP', qty: -g.qty, vendorId: lot.vendorId, sizeId: row.sizeId })
  }
  const event = await postEvent(tx, {
    moId: lot.moId,
    type: 'REGROUP',
    stepId: lot.stepId,
    vendorId: lot.vendorId,
    washLotId: lot.id,
    reason: `The washer mixed the bundles: ${mixed.reason}`,
    clientKey: key ? `${key}:regroup` : null,
    createdById: userId,
    moves,
  })
  await writeLinks(
    tx,
    links.map((l) => ({ parentKind: 'WASH_LOT' as const, parentCode: lot.code, childKind: 'BUNDLE' as const, childCode: l.code, qty: l.qty, uom: UOM, eventType: OUT_OF_LOT, eventId: event.id })),
  )
  return { made, lines, eventId: event.id }
}

// ─── Undo and cancel ───────────────────────────────────────────

/**
 * Takes a close back (R41): its work, then its re-bundling, while the pieces
 * are still where the close put them. Bundles made out of the lot stay on
 * file, empty, their links marked undone. The lot is open again, washed.
 */
export async function undoClose(tx: Tx, lotId: string, reason: string, userId: string) {
  const lot = await tx.washLot.findUnique({ where: { id: lotId } })
  if (!lot) throw new AppError('Wash lot not found', 404, 'NOT_FOUND')
  await openMo(tx, lot.moId)
  if (lot.status !== 'CLOSED') throw new AppError(`${lot.code} is not closed.`, 409, 'NOT_CLOSED')
  const events = await tx.wipEvent.findMany({ where: { washLotId: lot.id, reversedAt: null, type: { not: 'REVERSAL' } }, orderBy: { createdAt: 'desc' }, select: { id: true, type: true, jobWorkOrderId: true } })
  if (!events.length) throw new AppError(`${lot.code} has nothing recorded to undo.`, 409, 'NOTHING_TO_UNDO')
  for (const e of events) {
    try {
      await reverseEvent(tx, e.id, `Close of ${lot.code} undone: ${reason}`, userId)
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') {
        throw new AppError(`${lot.code} cannot be undone: some of its pieces have moved on since. Undo what came after it first.`, 409, 'MOVED_ON')
      }
      throw err
    }
    if (e.type === 'REGROUP') await reverseLinks(tx, OUT_OF_LOT, [e.id])
    if (e.type === 'VENDOR_RETURN' && e.jobWorkOrderId) await syncChallans(tx, e.jobWorkOrderId)
  }
  return tx.washLot.update({ where: { id: lot.id }, data: { status: 'WASHED', closedAt: null, regroupReason: null } })
}

/** Cancels a lot not closed: its bundles are free for another lot. Nothing on the floor changes. */
export async function cancelWashLot(tx: Tx, lotId: string, reason: string) {
  const lot = await tx.washLot.findUnique({ where: { id: lotId } })
  if (!lot) throw new AppError('Wash lot not found', 404, 'NOT_FOUND')
  await openMo(tx, lot.moId)
  if (lot.status === 'CLOSED') throw new AppError(`${lot.code} is closed: undo its close first.`, 409, 'CLOSED')
  if (lot.status === 'CANCELLED') throw new AppError(`${lot.code} is already cancelled.`, 409, 'CANCELLED')
  await reverseLinks(tx, INTO_LOT, [lot.id])
  return tx.washLot.update({ where: { id: lot.id }, data: { status: 'CANCELLED', notes: [lot.notes, `Cancelled: ${reason}`].filter(Boolean).join(' · ') } })
}

// ─── Bundle split (R24) ────────────────────────────────────────

export const splitSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  stepId: z.string().min(1),
  /** Where the pieces going ahead are: in hand, or done there. */
  bucket: z.enum(['WIP', 'DONE']),
  vendorId: z.string().min(1).optional().nullable(),
  qty: pcs.min(1, 'Say how many pieces go ahead'),
  reason: reasonText,
  clientKey,
})

/**
 * Part of a bundle goes ahead (R24, E21): a production manager splits it
 * where the pieces lie. The pieces go into a new bundle made from this one (its
 * parent), with a link carrying them, numbered from it (Step 8, audit G22): B012's
 * first is B012-A, then B012-B — a split of B012-A is B012-C, so the letters stay
 * short. Its own number on the order is the next one, kept out of sight.
 */
export async function splitBundle(tx: Tx, bundleId: string, d: z.infer<typeof splitSchema>, by: { userId: string; mayApprove: boolean }) {
  const b = await tx.productionBundle.findUnique({
    where: { id: bundleId },
    select: { id: true, code: true, moId: true, moLineId: true, cuttingOrderId: true, sizeId: true, plyFrom: true, plyTo: true, mo: { select: { moNumber: true } } },
  })
  if (!b) throw new AppError('Bundle not found', 404, 'NOT_FOUND')
  const mo = await openMo(tx, b.moId)
  if (d.clientKey && (await tx.wipEvent.findUnique({ where: { clientKey: d.clientKey }, select: { id: true } }))) return { duplicate: true, bundle: null }
  if (!by.mayApprove) throw new AppError('Splitting a bundle needs a production manager.', 403, 'NEEDS_APPROVAL')
  const step = stepOf(mo, d.stepId)
  const kept = await tx.sizeChange.findMany({ where: { fromBundleId: b.id, toBundleId: null, undoneAt: null }, select: { eventId: true } })
  const joined = await intoBundlesOf(tx, kept.map((c) => c.eventId))
  // Pieces moved into another bundle (since 26 Dec 2026) left this one a single size; only a change kept inside it mixes sizes.
  if (kept.some((c) => !joined.has(c.eventId))) {
    throw new AppError(`${b.code} holds pieces made as another size: it cannot be split.`, 409, 'MIXED_SIZES')
  }
  const rows = (await balancesOf(tx, b.moId)).filter((r) => r.bundleId === b.id && r.qty > 0)
  const here = rows.filter((r) => r.stepId === step.id && r.bucket === d.bucket && (r.vendorId ?? null) === (d.vendorId ?? null) && !r.reworkStepId).reduce((s, r) => s + r.qty, 0)
  if (d.qty > here) throw new AppError(`${b.code} has ${here} ${d.bucket === 'WIP' ? 'in hand' : 'done'} at ${step.name}, so ${d.qty} cannot go ahead.`, 409, 'NOT_ENOUGH_PIECES')
  const live = rows.filter((r) => !['PACKED', 'PACKED_B', 'SCRAPPED'].includes(r.bucket)).reduce((s, r) => s + r.qty, 0)
  if (d.qty >= live) throw new AppError(`That is all of ${b.code}: send it on as it is.`, 400, 'WHOLE_BUNDLE')
  const no = ((await tx.productionBundle.aggregate({ where: { moId: b.moId }, _max: { bundleNo: true } }))._max.bundleNo ?? 0) + 1
  const first = b.code.replace(/-[A-Z]{1,3}$/, '')
  const family = await tx.productionBundle.count({ where: { moId: b.moId, code: { startsWith: `${first}-` } } })
  const made = await tx.productionBundle.create({
    data: {
      code: `${first}-${splitLetter(family)}`,
      bundleNo: no,
      moId: b.moId,
      moLineId: b.moLineId,
      cuttingOrderId: b.cuttingOrderId,
      sizeId: b.sizeId,
      qty: d.qty,
      parentId: b.id,
      splitAtStepId: step.id,
      plyFrom: b.plyFrom,
      plyTo: b.plyTo,
    },
    select: { id: true, code: true, qty: true },
  })
  const event = await postEvent(tx, {
    ...captureOf(d),
    moId: b.moId,
    type: 'SPLIT',
    stepId: step.id,
    reason: d.reason,
    clientKey: d.clientKey ?? null,
    createdById: by.userId,
    moves: [
      { stepId: step.id, bundleId: b.id, bucket: d.bucket, qty: -d.qty, vendorId: d.vendorId ?? null },
      { stepId: step.id, bundleId: made.id, bucket: d.bucket, qty: d.qty, vendorId: d.vendorId ?? null },
    ],
  })
  // In the form the backfill writes a split's link: keyed by the bundle it made.
  await writeLinks(tx, [{ parentKind: 'BUNDLE', parentCode: b.code, childKind: 'BUNDLE', childCode: made.code, qty: d.qty, uom: UOM, eventType: SPLIT_LINK, eventId: made.id }])
  return { duplicate: false, bundle: made, from: b.code, eventId: event.id }
}

/** A split taken back while the new bundle's pieces are still where it put them. */
export async function undoSplit(tx: Tx, eventId: string, reason: string, userId: string) {
  const ev = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { moId: true, type: true } })
  if (!ev || ev.type !== 'SPLIT') throw new AppError('That split was not found.', 404, 'NOT_FOUND')
  await openMo(tx, ev.moId)
  const made = await tx.wipEntry.findFirst({ where: { eventId, qty: { gt: 0 } }, select: { bundleId: true } })
  const out = await reverseEvent(tx, eventId, reason, userId)
  if (made) await reverseLinks(tx, SPLIT_LINK, [made.bundleId], { parentKind: 'BUNDLE' })
  return out
}
