import type { HolderKind, Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference, getPreference } from '../../lib/preferences'
import { cancelCutting, createCutting, cuttingPrep } from '../cutting.service'
import { lockPackage, recordPackageMove } from '../package.service'
import { lockMo } from '../wip.service'
import { holderNames } from './custody.service'
import { bundlePlan, lotWarning, metres, r3, rollFigures, rollFiguresByMetres, sizeFigures, sizesAsReceived, type PlannedBundle, type RollFigures, type SizeFigures } from './layFigures'
import { reverseLinks, writeLinks } from './traceLinks.service'

/*
 * A lay with its rolls recorded (docs/16 R8–R18). The cutter scans the rolls
 * in the order laid and says the plies on each; the ERP works out the metres
 * used, checks every roll balances, ties the bundles by ply range, and saves
 * the lay through createCutting — the one path into the floor ledger — with
 * each roll's moves, its lay row and its links in the same transaction.
 */

type Db = Prisma.TransactionClient

/** The package moves and links a lay writes are found by these. */
export const LAY_REF = 'CUTTING'
export const LAY_UNDO_REF = 'CUTTING_CANCEL'
/** Roll → lay (metres used), and roll → bundle (plies). */
export const LAY_LINK = 'LAY'
export const PLY_LINK = 'PLY'

export const layRollSchema = z.object({
  packageId: z.string().min(1, 'Scan the roll'),
  /** The plies laid from it; left out when the receipt is entered in metres (byMetres). */
  plies: z.number().int('Plies are whole numbers').min(1, 'At least one ply').max(10_000).optional(),
  /** The metres used from it, as entered, when the receipt is entered in metres (23 Dec 2026). */
  used: z.number().min(0, 'Cannot be below nought').max(100_000).optional(),
  endBit: z.number().min(0, 'Cannot be below nought').max(100_000).default(0),
  damage: z.number().min(0, 'Cannot be below nought').max(100_000).default(0),
  damageReasonId: z.string().nullish(),
  short: z.number().min(0, 'Cannot be below nought').max(100_000).default(0),
  notes: z.string().trim().max(500).nullish(),
})

export const laySchema = z.object({
  /** The job card: one style in one colour. Taken from the issue when received against one. */
  moLineId: z.string().nullish(),
  cutDate: z.coerce.date().optional(),
  /** The cutting contractor, from the Contractors master. Rolls held by the cutting department are taken too (docs/16 §5.1). */
  contractorId: z.string().nullish(),
  cutterName: z.string().trim().max(120).nullish(),
  /** A ply's length; left out when the receipt is entered in metres (byMetres). */
  markerLength: z.number().positive('Enter the marker length').max(100).optional(),
  ratio: z.string().trim().max(120).nullish(),
  /** The ratio by size: how many of each the marker holds, and what was actually cut and rejected. */
  sizes: z
    .array(
      z.object({
        sizeId: z.string().nullable(),
        perPly: z.number().int().min(0).max(100).default(0),
        cut: z.number().int().min(0).nullish(),
        rejected: z.number().int().min(0).nullish(),
      }),
    )
    .min(1, 'Enter the ratio'),
  bundleSize: z.number().int().min(1).max(1000).optional(),
  rolls: z.array(layRollSchema).min(1, 'Scan at least one roll').max(100),
  allowExcess: z.boolean().optional(),
  /** A colour cut from rolls not of its own fabric (colour-wise BOM): a production manager's reason. */
  fabricOverrideReason: z.string().trim().max(300).nullish(),
  notes: z.string().trim().max(1000).nullish(),
  clientKey: z.string().trim().max(100).nullish(),
  /** Received against an issue with more still to come: saved as a batch of it, the issue kept open (23 Dec 2026). */
  moreToCome: z.boolean().optional(),
  /**
   * Entered in metres, with no layers (23 Dec 2026, the owner: "users enter the actual quantity received in metres
   * and pieces directly"): each roll's metres used as typed, each size's pieces as received; no marker length, no
   * plies, and the pieces tied into bundles of bundleSize. The same roll checks and balance as a lay by plies.
   */
  byMetres: z.boolean().optional(),
  /** Entered in metres: each size's bundles as tied (24 Dec 2026). Left out, one bundle a size, or bundles of bundleSize. */
  bundles: z.array(z.object({ sizeId: z.string().nullable(), qty: z.number().int().min(1).max(100_000) })).max(2000).optional(),
})
export type LayInput = z.infer<typeof laySchema>

export interface LayCheck {
  rolls: Array<RollFigures & { packageId: string; held: string; item: string; unit: string }>
  sizes: Array<SizeFigures & { code: string }>
  bundles: PlannedBundle[]
  totals: { plies: number; received: number; used: number; endBit: number; damage: number; short: number; pieces: number; rejected: number }
  /** Said, but the lay can still be saved. */
  warnings: string[]
  /** Each one stops the save. */
  problems: string[]
  oneRoll: boolean
  bundleSize: number | null
  /**
   * A colour-wise BOM's line cut from rolls not of its own fabric (21 Dec 2026):
   * the colour, its own fabrics and the rolls' fabric, so the screen can ask a
   * production manager for the reason. Null when the rolls are its own.
   */
  colourFabric: { colour: string; own: string[]; fabric: string } | null
}

type Held = Awaited<ReturnType<typeof lockPackage>>

/**
 * Everything a lay is checked against, without writing: the preview the lay
 * entry shows as it is filled in, and the first half of a save. Packages are
 * read under lock when `lock` is set (a save), and plainly for a preview.
 */
async function checkLay(tx: Db, moId: string, data: LayInput, opts: { lock: boolean; issueId?: string | null }) {
  const problems: string[] = []
  const warnings: string[] = []
  const prep = await cuttingPrep(tx, moId)
  const { mo } = prep
  const issue = opts.issueId ? await tx.cuttingOrder.findUnique({ where: { id: opts.issueId }, select: { moId: true, moLineId: true, status: true, cutOrderNumber: true, cutterName: true, fabricItemId: true } }) : null
  if (opts.issueId && (!issue || issue.moId !== moId)) throw new AppError('That issue to a cutting contractor was not found', 404, 'NOT_FOUND')
  const lineId = issue?.moLineId ?? data.moLineId ?? (prep.lines.length === 1 ? prep.lines[0].id : null)
  const line = lineId ? prep.lines.find((l) => l.id === lineId) : undefined
  if (lineId && !line) throw new AppError(`That line is not on ${mo.moNumber}`, 400, 'BAD_LINE')
  if (!line && mo.routed) problems.push('Say which line — style and colour — was cut.')

  // Who may have the rolls: the lay's cutter, or the department that cuts for
  // this order while cutters are not in the master (docs/16 §5.1).
  let contractor = data.contractorId ? await tx.contractor.findUnique({ where: { id: data.contractorId }, select: { id: true, code: true, name: true, isActive: true } }) : null
  if (data.contractorId && !contractor?.isActive) problems.push('That cutting contractor is not in the Contractors master, or is no longer in use.')
  // Received against an issue: from the contractor it was issued to, never another (24 Dec 2026, the owner: "a
  // different contractor would break the tracking").
  if (issue) {
    const own = issue.cutterName
      ? await tx.contractor.findFirst({ where: { name: { equals: issue.cutterName.trim(), mode: 'insensitive' }, isActive: true }, select: { id: true, code: true, name: true, isActive: true } })
      : null
    if (data.contractorId && data.contractorId !== own?.id) problems.push(`${issue.cutOrderNumber} was issued to ${issue.cutterName ?? 'the cutting department'}: receive it from them, not from another contractor.`)
    contractor = own
  }
  const cuttingDept = mo.cuttingStep ? (await tx.mOStep.findUnique({ where: { id: mo.cuttingStep.id }, select: { departmentId: true } }))?.departmentId ?? null : null

  // The rolls, in the order laid. Locked in id order, so two lays taking the
  // same rolls wait for each other rather than deadlock.
  const ids = data.rolls.map((r) => r.packageId)
  if (new Set(ids).size !== ids.length) problems.push('A roll is on this lay twice.')
  const pkgs = new Map<string, Held>()
  for (const id of [...new Set(ids)].sort()) {
    if (opts.lock) pkgs.set(id, await lockPackage(tx, id))
    else {
      const p = await tx.stockPackage.findUnique({
        where: { id },
        include: { item: { select: { name: true, code: true, type: true, uom: { select: { symbol: true } } } }, warehouse: { select: { name: true } } },
      })
      if (!p) throw new AppError('That package does not exist', 404, 'NOT_FOUND')
      pkgs.set(id, p)
    }
  }
  const held = await holderNames(tx, [...pkgs.values()].map((p) => ({ kind: p.holderKind, id: p.holderId })))
  const transitTo = new Map<string, string>()
  for (const p of pkgs.values()) {
    if (!p.openHandoverId) continue
    const h = await tx.packageHandover.findUnique({ where: { id: p.openHandoverId }, select: { toKind: true, toId: true } })
    if (h) transitTo.set(p.id, (await holderNames(tx, [{ kind: h.toKind, id: h.toId }]))({ kind: h.toKind, id: h.toId }))
  }
  const customerOf = new Map(
    (await tx.customer.findMany({ where: { id: { in: [...pkgs.values()].map((p) => p.ownerCustomerId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]),
  )
  const jobWorkFor = mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null
  const items = new Set<string>()
  for (const p of pkgs.values()) {
    items.add(p.itemId)
    const where = held({ kind: p.holderKind, id: p.holderId })
    if (p.status !== 'ON_FLOOR') {
      problems.push(
        p.status === 'IN_STOCK'
          ? `${p.code} is in ${p.warehouse?.name ?? 'a store'}: issue it on ${mo.moNumber}'s requisition first.`
          : `${p.code} is ${p.status === 'EMPTY' ? 'used up' : p.status.toLowerCase()}: nothing of it is left to lay.`,
      )
      continue
    }
    // E5: still on its way — nobody can lay it until it is counted in (R5).
    if (p.openHandoverId) {
      problems.push(`${p.code} is in transit to ${transitTo.get(p.id) ?? 'its receiver'}: count it in first.`)
      continue
    }
    if (p.heldForMoId !== moId) {
      const other = p.heldForMoId ? (await tx.manufacturingOrder.findUnique({ where: { id: p.heldForMoId }, select: { moNumber: true } }))?.moNumber : null
      problems.push(`${p.code} was issued for ${other ?? 'another order'}, not ${mo.moNumber}. Return it and issue it on this order's requisition.`)
      continue
    }
    // E4 (R8): held by the lay's cutter, or by the department that cuts.
    const byCutter = p.holderKind === 'CONTRACTOR' && contractor && p.holderId === contractor.id
    const byDept = p.holderKind === 'DEPARTMENT' && (cuttingDept ? p.holderId === cuttingDept : !mo.routed)
    if (!byCutter && !byDept) {
      problems.push(
        p.holderKind === 'CONTRACTOR' && !contractor
          ? `${p.code} is held by ${where}: pick them as this lay's cutter, or have it handed on.`
          : `${p.code} is held by ${where}, not by ${contractor ? `${contractor.code} ${contractor.name}` : 'the cutting department'}: it cannot go on this lay until it is handed on.`,
      )
    }
    // E6 (R8): whose cloth it is.
    if (p.ownership === 'CUSTOMER_OWNED' && p.ownerCustomerId !== jobWorkFor) {
      problems.push(`${p.code} is ${customerOf.get(p.ownerCustomerId ?? '') ?? 'a customer'}'s fabric, and ${mo.moNumber} is not their job-work order.`)
    }
    if (p.ownership !== 'CUSTOMER_OWNED' && jobWorkFor) problems.push(`${p.code} is our own fabric, and ${mo.moNumber} is a job-work order cut from the customer's fabric.`)
  }
  if (items.size > 1) {
    // Each fabric by its code too: a fabric's colour variants share its name.
    const byFabric = new Map<string, string[]>()
    for (const p of pkgs.values()) {
      const it = `${p.item.code} ${p.item.name}`
      byFabric.set(it, [...(byFabric.get(it) ?? []), p.code])
    }
    problems.push(`A lay cuts one fabric, and these rolls are ${byFabric.size}: ${[...byFabric].map(([it, rolls]) => `${rolls.join(', ')} ${rolls.length === 1 ? 'is' : 'are'} ${it}`).join('; ')}. Take one fabric's rolls off.`)
  }

  // A colour-wise BOM (21 Dec 2026): the rolls are the colour's own fabric, or the one its issue went with (allowed
  // then), or another with a production manager's reason — asked for on the screen, kept on the lay's note.
  let colourFabric: LayCheck['colourFabric'] = null
  const rollItem = items.size === 1 ? [...items][0] : null
  if (line?.ownFabrics && rollItem && !line.ownFabrics.includes(rollItem) && issue?.fabricItemId !== rollItem) {
    const code = [...pkgs.values()][0].item.code
    colourFabric = { colour: line.color, own: line.ownFabricCodes, fabric: code }
    const reason = data.fabricOverrideReason?.trim()
    if (!reason) problems.push(`${line.color} is cut from its own fabric, ${line.ownFabricCodes.join(' or ')}: ${code} is not ${line.color}'s. A production manager can allow it with a reason.`)
    else warnings.push(`Cut from ${code} instead of ${line.color}'s own fabric: ${reason}.`)
  }

  // The roll figures and their balance (R10, R11).
  const [endAllowanceCm, tolerance, oneRollPref] = await Promise.all([
    getNumericPreference('stickerEndAllowanceCm', 0),
    getNumericPreference('stickerLayTolerance', 0.05),
    getPreference<boolean>('stickerBundlesOneRoll', true),
  ])
  const oneRoll = oneRollPref !== false
  const laidBefore = new Set(
    (await tx.cuttingLayRoll.findMany({ where: { packageId: { in: ids }, cuttingOrder: { status: { not: 'CANCELLED' } } }, select: { packageId: true } })).map((r) => r.packageId),
  )
  // Entered by plies: a marker length and each roll's plies; entered in metres: each roll's metres used.
  if (data.byMetres) {
    for (const r of data.rolls) if (r.used == null) problems.push(`${pkgs.get(r.packageId)?.code ?? 'A roll'}: enter the metres used from it.`)
  } else {
    if (!(Number(data.markerLength) > 0)) problems.push('Enter the marker length.')
    for (const r of data.rolls) if (!(Number(r.plies) > 0)) problems.push(`${pkgs.get(r.packageId)?.code ?? 'A roll'}: enter the plies laid from it.`)
  }
  const rollsIn = data.rolls.map((r) => {
    const p = pkgs.get(r.packageId)!
    return { code: p.code, received: r3(Number(p.qty)), plies: r.plies ?? 0, endBit: r.endBit, damage: r.damage, short: r.short, lotNo: p.lotNo, firstLay: !laidBefore.has(p.id) }
  })
  const unitOf = [...pkgs.values()][0]?.item.uom?.symbol ?? 'm'
  const figures = data.byMetres
    ? rollFiguresByMetres(rollsIn.map((r, i) => ({ ...r, used: data.rolls[i].used ?? 0 })), tolerance, unitOf)
    : rollFigures(rollsIn, data.markerLength ?? 0, endAllowanceCm, tolerance, unitOf)
  for (const f of figures) if (!f.balanced) problems.push(`${f.sum}.`)
  if (data.byMetres) {
    // A roll ticked was cut from (24 Dec 2026): something was used from it.
    for (const f of figures) if (f.balanced && !(f.used > 0)) problems.push(`${f.code}: nothing was used from it. Untick it if it was not cut from.`)
    // One lot to a receipt, so no bundle mixes shades.
    if (new Set(rollsIn.map((r) => (r.lotNo ?? '').trim()).filter(Boolean)).size > 1) problems.push('These rolls are from different lots. Save each lot as a separate receipt.')
  }
  const reasons = new Map(
    (await tx.lossReason.findMany({ where: { id: { in: data.rolls.map((r) => r.damageReasonId).filter((x): x is string => !!x) } }, select: { id: true, isActive: true, appliesTo: true } })).map((r) => [r.id, r]),
  )
  for (const [i, r] of data.rolls.entries()) {
    if (r.damage > 0 && !r.damageReasonId) problems.push(`${figures[i].code}: say why ${metres(r.damage)} was damaged — the loss reason says who bears it.`)
    const reason = r.damageReasonId ? reasons.get(r.damageReasonId) : null
    if (r.damageReasonId && (!reason?.isActive || reason.appliesTo === 'PIECES')) problems.push(`${figures[i].code}: that loss reason is not one for fabric.`)
  }

  // Pieces by size (R12).
  const totalPlies = figures.length ? figures[figures.length - 1].plyTo : 0
  const sized = line ? line.sizes.length > 0 : prep.sizes.length > 0
  const sizeCode = new Map((line?.sizes ?? prep.sizes).map((z) => [z.sizeId, z.code]))
  for (const z of data.sizes) {
    if (sized && (!z.sizeId || !sizeCode.has(z.sizeId))) problems.push(`That size is not on ${line ? `${line.style.code} ${line.color}` : mo.moNumber}.`)
    if (!sized && z.sizeId) problems.push(`${line ? `${line.style.code} ${line.color}` : mo.moNumber} has no sizes: give the pieces a ply without one.`)
  }
  const pieces = data.byMetres
    ? sizesAsReceived(data.sizes.filter((z) => (z.cut ?? 0) > 0 || (z.rejected ?? 0) > 0).map((z) => ({ ...z, code: z.sizeId ? (sizeCode.get(z.sizeId) ?? '') : '' })))
    : sizeFigures(
        totalPlies,
        data.sizes.filter((z) => z.perPly > 0).map((z) => ({ ...z, code: z.sizeId ? (sizeCode.get(z.sizeId) ?? '') : '' })),
      )
  problems.push(...pieces.errors)
  // In the line's size order, as bundles are numbered today.
  const order = new Map((line?.sizes ?? []).map((z, i) => [z.sizeId, i]))
  pieces.sizes.sort((a, b) => (order.get(a.sizeId ?? '') ?? 0) - (order.get(b.sizeId ?? '') ?? 0))

  const bundleSize = mo.routed ? (data.bundleSize ?? prep.defaultBundleSize) : null
  // Entered in metres there are no plies to tie by: the save ties each size into bundles of bundleSize.
  let bundles: PlannedBundle[] = []
  if (!data.byMetres) bundles = mo.routed && bundleSize ? bundlePlan(figures, pieces.sizes, bundleSize, oneRoll) : []
  else if (data.bundles?.length) {
    // As typed, size by size: each size's bundles add up to its good pieces.
    for (const z of pieces.sizes) {
      const typed = data.bundles.filter((b) => (b.sizeId ?? '') === (z.sizeId ?? '')).reduce((s, b) => s + b.qty, 0)
      if (z.good > 0 && typed !== z.good) problems.push(`${z.code ? `Size ${z.code}` : 'The pieces'}: bundles add up to ${typed}, good pieces are ${z.good}.`)
    }
    if (data.bundles.some((b) => !pieces.sizes.some((z) => z.good > 0 && (z.sizeId ?? '') === (b.sizeId ?? '')))) problems.push('A bundle is for a size with no good pieces.')
    const part = new Map<string, number>()
    bundles = data.bundles.map((b) => {
      const k = b.sizeId ?? ''
      part.set(k, (part.get(k) ?? 0) + 1)
      return { sizeId: b.sizeId, sizeCode: b.sizeId ? (sizeCode.get(b.sizeId) ?? '') : '', part: part.get(k)!, plyFrom: 0, plyTo: 0, qty: b.qty, rolls: [] }
    })
  }
  const lots = data.byMetres ? null : lotWarning(figures, oneRoll)
  if (lots) warnings.push(lots)

  const sum = (f: (r: RollFigures) => number) => r3(figures.reduce((s, r) => s + f(r), 0))
  const check: LayCheck = {
    rolls: figures.map((f, i) => {
      const p = pkgs.get(data.rolls[i].packageId)!
      return { ...f, packageId: p.id, held: held({ kind: p.holderKind, id: p.holderId }), item: p.item.name, unit: p.item.uom?.symbol ?? '' }
    }),
    sizes: pieces.sizes.map((z) => ({ ...z, code: z.code })),
    bundles,
    totals: {
      plies: totalPlies,
      received: sum((r) => r.received),
      used: sum((r) => r.used),
      endBit: sum((r) => r.endBit),
      damage: sum((r) => r.damage),
      short: sum((r) => r.short),
      pieces: pieces.sizes.reduce((s, z) => s + z.good, 0),
      rejected: pieces.sizes.reduce((s, z) => s + z.rejected, 0),
    },
    warnings,
    problems,
    oneRoll,
    bundleSize,
    colourFabric,
  }
  return { check, prep, line, contractor, pkgs, issue, itemId: [...items][0] ?? null }
}

/** The preview the lay entry shows before a save: figures, sums, bundles, and what would stop it. */
export async function previewLay(tx: Db, moId: string, data: LayInput, opts: { issueId?: string | null } = {}) {
  return (await checkLay(tx, moId, data, { lock: false, issueId: opts.issueId })).check
}

/**
 * Saves a lay with its rolls recorded (R14), in the caller's transaction:
 * the cutting through createCutting with bundles by ply range; a CONSUMED
 * move of what each roll gave, a LOSS move of what was damaged or short;
 * each roll left holding its end-bit; the lay's roll rows; and the links
 * roll → lay (metres) and roll → bundle (plies).
 */
export async function saveLay(tx: Db, moId: string, data: LayInput, userId: string, opts: { mayApprove?: boolean; issueId?: string | null } = {}) {
  // Floor writes take the order's lock first (R40), then the packages'.
  await lockMo(tx, moId)
  // The same save sent twice (R39): the second finds the first's cutting, and writes nothing.
  if (data.clientKey) {
    const dup = await tx.wipEvent.findUnique({ where: { clientKey: data.clientKey }, select: { cuttingOrderId: true } })
    if (dup?.cuttingOrderId) {
      const cut = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: dup.cuttingOrderId } })
      const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: cut.id }, orderBy: { bundleNo: 'asc' }, select: { id: true, code: true, qty: true, plyFrom: true, plyTo: true } })
      return { cut, check: null, bundles, repeat: true }
    }
  }
  const { check, line, contractor, pkgs, itemId } = await checkLay(tx, moId, data, { lock: true, issueId: opts.issueId })
  if (check.problems.length) throw new AppError(check.problems.join(' '), 400, 'LAY_REFUSED')
  if (!itemId) throw new AppError('Scan at least one roll', 400, 'NO_ROLLS')
  const t = check.totals
  const sized = check.sizes.some((z) => z.sizeId)
  const lots = [...new Set(check.rolls.map((r) => (r.lotNo ?? '').trim()).filter(Boolean))].join(', ')

  const cut = await createCutting(
    tx,
    moId,
    {
      cutDate: data.cutDate,
      moLineId: line?.id ?? null,
      fabricItemId: itemId,
      // What the cutter held of the rolls, what they gave, and what was lost on the lay.
      fabricGiven: t.received,
      fabricUsed: t.used,
      wastage: r3(t.damage + t.short),
      noOfLayers: data.byMetres ? null : t.plies,
      lotNo: lots ? lots.slice(0, 60) : null,
      ratio: data.ratio ?? null,
      cutterName: contractor?.name ?? data.cutterName ?? null,
      bundleSize: check.bundleSize ?? undefined,
      ...(sized ? { sizes: check.sizes.map((z) => ({ sizeId: z.sizeId!, qty: z.good })) } : { pieces: t.pieces }),
      allowExcess: data.allowExcess,
      fabricOverrideReason: data.fabricOverrideReason ?? null,
      notes: data.notes ?? null,
      clientKey: data.clientKey ?? null,
      moreToCome: data.moreToCome,
      // The lay's own cutter, when picked from the master (R23); else the cutting step's.
      ...(contractor ? { contractorId: contractor.id } : {}),
    } as Parameters<typeof createCutting>[2],
    userId,
    {
      mayApprove: opts.mayApprove,
      issueId: opts.issueId ?? undefined,
      rolls: true,
      // Bundles typed for a receipt in metres have no plies: made without a ply range.
      bundlePlan: check.bundles.length ? (data.byMetres ? check.bundles.map((b) => ({ sizeId: b.sizeId, qty: b.qty })) : check.bundles) : undefined,
    },
  )
  const rejected: Record<string, number> = {}
  for (const z of check.sizes) if (z.rejected > 0) rejected[z.sizeId ?? ''] = z.rejected
  await tx.cuttingOrder.update({
    where: { id: cut.id },
    data: { markerLength: data.byMetres ? null : (data.markerLength ?? null), rollsRecorded: true, ...(Object.keys(rejected).length ? { rejectedBreakup: rejected } : {}) },
  })

  const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: cut.id }, orderBy: { bundleNo: 'asc' }, select: { id: true, code: true, qty: true, plyFrom: true, plyTo: true } })
  const links: Parameters<typeof writeLinks>[1] = []
  for (const [i, r] of check.rolls.entries()) {
    const input = data.rolls[i]
    const p = pkgs.get(r.packageId)!
    const row = await tx.cuttingLayRoll.create({
      data: {
        cuttingOrderId: cut.id,
        packageId: p.id,
        seq: r.seq,
        plyFrom: r.plyFrom,
        plyTo: r.plyTo,
        plies: r.plies,
        receivedQty: r.received,
        usedQty: r.used,
        endBitQty: r.endBit,
        damageQty: r.damage,
        damageReasonId: r.damage > 0 ? (input.damageReasonId ?? null) : null,
        shortQty: r.short,
        notes: input.notes ?? null,
      },
    })
    // The roll's own moves: what it gave the lay, what was lost on it, and it
    // is left holding its end-bit, with whoever had it.
    const base = { warehouseId: p.warehouseId, referenceType: LAY_REF, referenceId: cut.id, referenceNumber: cut.cutOrderNumber, userId, holderKind: p.holderKind, holderId: p.holderId }
    let balance = r.received
    const step = async (type: 'CONSUMED' | 'LOSS' | 'CORRECTED', qty: number, notes: string, lossReasonId?: string | null) => {
      if (Math.abs(qty) <= 0.0005) return
      balance = r3(balance + qty)
      await recordPackageMove(tx, { ...base, packageId: p.id, type, qty, balanceAfter: balance, notes, lossReasonId: lossReasonId ?? null })
    }
    await step('CONSUMED', -r.used, data.byMetres ? `${metres(r.used)} ${r.unit} used on ${cut.cutOrderNumber}` : `${r.plies} plies (${r.plyFrom}–${r.plyTo}) on ${cut.cutOrderNumber}: ${metres(r.used)} ${r.unit} used`)
    await step('LOSS', -r.damage, `${metres(r.damage)} ${r.unit} damaged on ${cut.cutOrderNumber}`, input.damageReasonId)
    await step('LOSS', -r.short, `${metres(r.short)} ${r.unit} short on ${cut.cutOrderNumber}, against ${r.held}`)
    // What the lay tolerance let pass, so the end-bit is what was measured.
    await step('CORRECTED', r3(r.endBit - balance), `Within the lay tolerance on ${cut.cutOrderNumber}`)
    const left = r3(r.endBit)
    await tx.stockPackage.update({
      where: { id: p.id },
      data: left > 0.0005 ? { qty: left } : { qty: 0, status: 'EMPTY', holderKind: null, holderId: null, heldSince: null },
    })
    links.push({ parentKind: 'PACKAGE', parentCode: p.code, childKind: 'LAY', childCode: cut.cutOrderNumber, qty: r.used, uom: r.unit, eventType: LAY_LINK, eventId: row.id })
  }
  // Each bundle from its rolls, with the plies it took from each (R13).
  for (const [i, b] of check.bundles.entries()) {
    const made = bundles[i]
    if (!made) break
    for (const from of b.rolls) {
      links.push({ parentKind: 'PACKAGE', parentCode: from.code, childKind: 'BUNDLE', childCode: made.code, qty: from.plies, uom: 'ply', eventType: PLY_LINK, eventId: made.id })
    }
  }
  await writeLinks(tx, links)
  return { cut: await tx.cuttingOrder.findUniqueOrThrow({ where: { id: cut.id } }), check: check as LayCheck | null, bundles, repeat: false }
}

/**
 * Undoes a rolls-recorded lay (R17, R41): only while none of its bundles has
 * moved and no roll has moved since — its end-bit not returned, laid again,
 * handed on or declared waste. Each roll gets back what it held when the lay
 * began, with whoever held it; the lay's links are marked reversed; the
 * cutting is cancelled as before.
 */
export async function undoLay(tx: Db, cuttingOrderId: string, reason: string, userId: string, opts: { inGroup?: boolean } = {}) {
  const head = await tx.cuttingOrder.findUnique({ where: { id: cuttingOrderId }, select: { moId: true } })
  if (!head) throw new AppError('Cutting not found', 404, 'NOT_FOUND')
  await lockMo(tx, head.moId)
  const cut = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: cuttingOrderId }, include: { layRolls: { orderBy: { seq: 'asc' } } } })
  if (!cut.rollsRecorded) throw new AppError(`${cut.cutOrderNumber} was not recorded roll by roll: cancel it as before.`, 400, 'NOT_ROLLS_RECORDED')
  if (cut.status === 'CANCELLED') throw new AppError(`${cut.cutOrderNumber} is already cancelled`, 409, 'ALREADY_CANCELLED')
  // One colour of a lay of several colours is undone only with the rest of the lay (docs/16 §23).
  if (cut.layGroup && !opts.inGroup) {
    throw new AppError(`${cut.cutOrderNumber} was laid with other colours, as lay ${cut.layGroup}: undo the whole lay, every colour together.`, 409, 'IN_LAY_GROUP')
  }
  const pkgs = new Map<string, Held>()
  for (const id of [...new Set(cut.layRolls.map((r) => r.packageId))].sort()) pkgs.set(id, await lockPackage(tx, id))
  for (const r of cut.layRolls) {
    const p = pkgs.get(r.packageId)!
    // A reprint or a corrected note is not a move of the cloth.
    const last = await tx.stockPackageMove.findFirst({ where: { packageId: p.id, type: { notIn: ['PRINTED', 'EDITED'] } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    if (!last || last.referenceType !== LAY_REF || last.referenceId !== cut.id) {
      throw new AppError(
        `${p.code}'s end-bit has moved since ${cut.cutOrderNumber}${last?.referenceNumber ? ` (${last.referenceNumber})` : ''}, so the lay cannot be undone. Take that back first.`,
        409,
        'ROLL_MOVED_ON',
      )
    }
  }
  // Its bundles first: refused if any piece has moved on (E13).
  await cancelCutting(tx, cut.id, reason, userId)
  const consumed = await tx.stockPackageMove.findMany({ where: { referenceType: LAY_REF, referenceId: cut.id, type: 'CONSUMED' }, select: { packageId: true, holderKind: true, holderId: true } })
  const holderOf = new Map(consumed.map((m) => [m.packageId, { kind: m.holderKind as HolderKind | null, id: m.holderId }]))
  for (const r of cut.layRolls) {
    const p = pkgs.get(r.packageId)!
    const back = r3(Number(r.receivedQty))
    const holder = holderOf.get(p.id) ?? { kind: null, id: null }
    await tx.stockPackage.update({ where: { id: p.id }, data: { qty: back, status: 'ON_FLOOR', holderKind: holder.kind, holderId: holder.id, heldSince: new Date() } })
    await recordPackageMove(tx, {
      packageId: p.id,
      type: 'CORRECTED',
      qty: r3(back - Number(p.qty)),
      balanceAfter: back,
      warehouseId: p.warehouseId,
      referenceType: LAY_UNDO_REF,
      referenceId: cut.id,
      referenceNumber: cut.cutOrderNumber,
      notes: `${cut.cutOrderNumber} undone (${reason}): ${metres(back)} back on the roll`,
      userId,
      holderKind: holder.kind,
      holderId: holder.id,
    })
  }
  const bundleIds = (await tx.productionBundle.findMany({ where: { cuttingOrderId: cut.id }, select: { id: true } })).map((b) => b.id)
  await reverseLinks(tx, LAY_LINK, cut.layRolls.map((r) => r.id))
  await reverseLinks(tx, PLY_LINK, bundleIds)
  return tx.cuttingOrder.findUniqueOrThrow({ where: { id: cut.id } })
}
