import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { lockMo } from '../wip.service'
import { laySchema, layRollSchema, previewLay, saveLay, undoLay, type LayCheck } from './lay.service'
import { laySheetData } from './paperCards.service'

/*
 * A lay of several colours (docs/16 §23, Phase 9): several colours of one order, each from its own
 * rolls, stacked on one table and cut together. Each colour keeps its own ratio (the owner's choice,
 * 14 Dec 2026) and is received against its own cutting issue, so its job card, bundles, stickers and
 * fabric figures stay its own. The lay as a whole is shown under one number: its first colour's.
 *
 * Every colour goes through saveLay, the one way a lay with rolls is saved, all in one transaction:
 * the whole lay is saved, or none of it.
 */

type Db = Prisma.TransactionClient | PrismaClient

const partSchema = z.object({
  /** The colour's cutting issue: it says the colour (its job card's line) and its cut number. */
  issueId: z.string().min(1, 'Pick the colour'),
  /** This colour's own marker length, when not the lay's. */
  markerLength: z.number().positive('Enter the marker length').max(100).nullish(),
  /** This colour's own ratio: how many of each size a ply of it gives. */
  ratio: z.string().trim().max(120).nullish(),
  sizes: laySchema.shape.sizes,
  rolls: z.array(layRollSchema).min(1, 'Scan at least one roll of this colour').max(100),
})

export const layGroupSchema = z.object({
  cutDate: z.coerce.date().optional(),
  contractorId: z.string().nullish(),
  cutterName: z.string().trim().max(120).nullish(),
  /** The marker length every colour takes unless it gives its own. */
  markerLength: z.number().positive('Enter the marker length').max(100),
  bundleSize: z.number().int().min(1).max(1000).optional(),
  allowExcess: z.boolean().optional(),
  notes: z.string().trim().max(1000).nullish(),
  clientKey: z.string().trim().max(90).nullish(),
  parts: z.array(partSchema).min(2, 'A lay of several colours has two colours or more: one colour is an ordinary lay.').max(20),
})
export type LayGroupInput = z.infer<typeof layGroupSchema>

const issueSelect = {
  id: true,
  moId: true,
  moLineId: true,
  status: true,
  rollsRecorded: true,
  cutOrderNumber: true,
  ratio: true,
  layGroup: true,
  fabricItemId: true,
  fabricItem: { select: { code: true, name: true } },
  moLine: { select: { color: true, styleId: true, style: { select: { code: true } } } },
} satisfies Prisma.CuttingOrderSelect

/** The colours' issues, and what stops them going on one lay together. */
async function groupIssues(db: Db, moId: string, d: LayGroupInput) {
  const ids = d.parts.map((p) => p.issueId)
  const issues = await db.cuttingOrder.findMany({ where: { id: { in: ids } }, select: issueSelect })
  const byId = new Map(issues.map((i) => [i.id, i]))
  const problems: string[] = []
  if (new Set(ids).size !== ids.length) problems.push('A colour is on this lay twice.')
  for (const id of ids) {
    const i = byId.get(id)
    if (!i || i.moId !== moId) throw new AppError('One of those cutting issues is not on this order.', 404, 'NOT_FOUND')
    if (i.status !== 'IN_PROGRESS') problems.push(`${i.cutOrderNumber} is ${i.status === 'CANCELLED' ? 'cancelled' : 'already received'}: it cannot go on this lay.`)
    if (!i.moLineId) problems.push(`${i.cutOrderNumber} names no colour of the order.`)
  }
  const lines = issues.map((i) => i.moLineId).filter(Boolean)
  if (new Set(lines).size !== lines.length) {
    const same = issues.find((a) => issues.some((b) => b.id !== a.id && b.moLineId === a.moLineId))
    problems.push(`Two of these issues are the same colour (${same?.moLine?.color ?? ''}): lay one colour once.`)
  }
  const styles = new Set(issues.map((i) => i.moLine?.styleId).filter(Boolean))
  if (styles.size > 1) problems.push(`A lay of several colours is one style: ${[...new Set(issues.map((i) => i.moLine?.style.code))].join(' and ')} are on it.`)
  // A roll is one colour's: never on two colours of the lay.
  const seen = new Map<string, number>()
  for (const p of d.parts) for (const id of new Set(p.rolls.map((r) => r.packageId))) seen.set(id, (seen.get(id) ?? 0) + 1)
  const twice = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id)
  if (twice.length) {
    const codes = await db.stockPackage.findMany({ where: { id: { in: twice } }, select: { code: true } })
    problems.push(`${codes.map((c) => c.code).join(', ')} ${codes.length === 1 ? 'is' : 'are'} on two colours: a roll is laid as one colour.`)
  }
  // Each colour from its own fabric: a roll of another colour's cloth is refused, so two colours are never mixed up.
  const pkgIds = [...new Set(d.parts.flatMap((p) => p.rolls.map((r) => r.packageId)))]
  const pkgs = new Map((await db.stockPackage.findMany({ where: { id: { in: pkgIds } }, select: { id: true, code: true, itemId: true, item: { select: { name: true } } } })).map((p) => [p.id, p]))
  for (const p of d.parts) {
    const i = byId.get(p.issueId)!
    if (!i.fabricItemId) continue
    for (const r of p.rolls) {
      const pk = pkgs.get(r.packageId)
      if (pk && pk.itemId !== i.fabricItemId) problems.push(`${pk.code} is ${pk.item.name}, not ${colourOf(i)}'s fabric (${i.fabricItem?.code} ${i.fabricItem?.name}).`)
    }
  }
  return { issues: ids.map((id) => byId.get(id)!), problems }
}

const colourOf = (i: { cutOrderNumber: string; moLine: { color: string } | null }) => i.moLine?.color ?? i.cutOrderNumber

/** Said beside a colour laid to another marker than the first colour's (the owner, 14 Dec 2026). */
export const DIFFERENT_MARKER = 'Different marker: only possible as a step lay on a longer table'

/**
 * Whether colour `k` is laid to a different marker from the first colour's: its marker length, or
 * what a ply of it gives of any size, is not the first colour's. Its own figures are kept either way.
 */
export function differentMarker(d: LayGroupInput, k: number) {
  if (k === 0) return false
  const first = d.parts[0]
  const p = d.parts[k]
  if ((p.markerLength ?? d.markerLength) !== (first.markerLength ?? d.markerLength)) return true
  const ratio = (x: LayGroupInput['parts'][number]) => new Map(x.sizes.map((z) => [z.sizeId ?? '', z.perPly]))
  const a = ratio(first)
  const b = ratio(p)
  return [...new Set([...a.keys(), ...b.keys()])].some((id) => (a.get(id) ?? 0) !== (b.get(id) ?? 0))
}

/** One colour of the lay, as an ordinary lay's input. */
function partInput(d: LayGroupInput, i: number) {
  const p = d.parts[i]
  return laySchema.parse({
    cutDate: d.cutDate,
    contractorId: d.contractorId ?? null,
    cutterName: d.cutterName ?? null,
    markerLength: p.markerLength ?? d.markerLength,
    ratio: p.ratio ?? null,
    bundleSize: d.bundleSize,
    sizes: p.sizes,
    rolls: p.rolls,
    allowExcess: d.allowExcess,
    notes: d.notes ?? null,
    // Each colour's save its own key: the same lay sent twice finds every colour saved.
    clientKey: d.clientKey ? `${d.clientKey}-${i + 1}` : null,
  })
}

/** The lay worked out as it is filled in: each colour's figures, rolls, pieces and bundles, and what would stop it. */
export async function previewLayGroup(tx: Prisma.TransactionClient, moId: string, d: LayGroupInput) {
  const { issues, problems } = await groupIssues(tx, moId, d)
  const parts: Array<{ issueId: string; cutOrderNumber: string; colour: string; differentMarker: boolean; note: string | null; check: LayCheck }> = []
  for (const [k, i] of issues.entries()) {
    const differs = differentMarker(d, k)
    parts.push({ issueId: i.id, cutOrderNumber: i.cutOrderNumber, colour: colourOf(i), differentMarker: differs, note: differs ? DIFFERENT_MARKER : null, check: await previewLay(tx, moId, partInput(d, k), { issueId: i.id }) })
  }
  const all = parts.flatMap((p) => p.check.problems.map((x) => `${p.colour}: ${x}`))
  return {
    code: issues[0]?.cutOrderNumber ?? null,
    parts,
    problems: [...problems, ...all],
    totals: {
      plies: parts.reduce((s, p) => s + p.check.totals.plies, 0),
      pieces: parts.reduce((s, p) => s + p.check.totals.pieces, 0),
      bundles: parts.reduce((s, p) => s + p.check.bundles.length, 0),
      rolls: parts.reduce((s, p) => s + p.check.rolls.length, 0),
    },
  }
}

/**
 * Saves a lay of several colours: every colour through saveLay against its own issue — its cut,
 * bundles, stickers, roll moves and links — then marks them all with the lay's number. All of it,
 * or none of it.
 */
export async function saveLayGroup(tx: Prisma.TransactionClient, moId: string, d: LayGroupInput, userId: string, opts: { mayApprove?: boolean } = {}) {
  await lockMo(tx, moId)
  // The same lay sent twice: its first colour's save is found, and the lay it made is returned.
  if (d.clientKey) {
    const dup = await tx.wipEvent.findUnique({ where: { clientKey: `${d.clientKey}-1` }, select: { cuttingOrderId: true } })
    if (dup?.cuttingOrderId) {
      const first = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: dup.cuttingOrderId }, select: { layGroup: true, cutOrderNumber: true } })
      return { code: first.layGroup ?? first.cutOrderNumber, parts: await layGroupParts(tx, first.layGroup ?? first.cutOrderNumber), repeat: true }
    }
  }
  const { issues, problems } = await groupIssues(tx, moId, d)
  if (problems.length) throw new AppError(problems.join(' '), 400, 'LAY_REFUSED')
  const saved: Array<{ colour: string; cutId: string; cutOrderNumber: string; pieces: number; bundles: number; rolls: number }> = []
  for (const [k, i] of issues.entries()) {
    try {
      const out = await saveLay(tx, moId, partInput(d, k), userId, { mayApprove: opts.mayApprove, issueId: i.id })
      saved.push({ colour: colourOf(i), cutId: out.cut.id, cutOrderNumber: out.cut.cutOrderNumber, pieces: out.cut.actualPieces, bundles: out.bundles.length, rolls: out.check?.rolls.length ?? 0 })
    } catch (err) {
      if (err instanceof AppError) throw new AppError(`${colourOf(i)}: ${err.message}`, err.statusCode, err.code)
      throw err
    }
  }
  const code = saved[0].cutOrderNumber
  await tx.cuttingOrder.updateMany({ where: { id: { in: saved.map((s) => s.cutId) } }, data: { layGroup: code } })
  return { code, parts: saved, repeat: false }
}

/** The colours' cuts of a lay, by its number. */
export async function layGroupParts(db: Db, code: string) {
  const cuts = await db.cuttingOrder.findMany({
    where: { layGroup: code },
    orderBy: { cutOrderNumber: 'asc' },
    select: { id: true, cutOrderNumber: true, status: true, actualPieces: true, moLine: { select: { color: true } }, _count: { select: { bundles: true, layRolls: true } } },
  })
  return cuts.map((c) => ({ colour: c.moLine?.color ?? c.cutOrderNumber, cutId: c.id, cutOrderNumber: c.cutOrderNumber, status: c.status, pieces: c.actualPieces, bundles: c._count.bundles, rolls: c._count.layRolls }))
}

/**
 * Undoes a lay of several colours, all its colours together, while nothing of it has moved (R17):
 * each colour as undoLay undoes a lay, its bundles cancelled and every roll given back what it held.
 */
export async function undoLayGroup(tx: Prisma.TransactionClient, code: string, reason: string, userId: string) {
  const cuts = await tx.cuttingOrder.findMany({ where: { layGroup: code, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' }, select: { id: true, moId: true } })
  if (!cuts.length) throw new AppError(`No lay ${code} of several colours to undo.`, 404, 'NOT_FOUND')
  await lockMo(tx, cuts[0].moId)
  for (const c of cuts) await undoLay(tx, c.id, `${reason} (the whole lay ${code})`, userId, { inGroup: true })
  return layGroupParts(tx, code)
}

/** The order's cutting issues still with a cutter and not yet laid: the colours a lay can take together. */
export async function openIssues(db: Db, moId: string) {
  const issues = await db.cuttingOrder.findMany({
    where: { moId, status: 'IN_PROGRESS', rollsRecorded: false },
    orderBy: { cutOrderNumber: 'asc' },
    select: {
      id: true,
      cutOrderNumber: true,
      cutterName: true,
      ratio: true,
      bundleSize: true,
      plannedPieces: true,
      plannedBreakup: true,
      fabricItem: { select: { code: true, name: true, uom: { select: { symbol: true } } } },
      moLine: { select: { id: true, color: true, style: { select: { code: true, name: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } }, jobCard: { select: { jobCardNumber: true } } } },
    },
  })
  return issues.map((i) => ({
    id: i.id,
    cutOrderNumber: i.cutOrderNumber,
    cutterName: i.cutterName,
    ratio: i.ratio,
    bundleSize: i.bundleSize,
    plannedPieces: i.plannedPieces,
    plannedBreakup: (i.plannedBreakup as Record<string, number> | null) ?? null,
    fabric: i.fabricItem ? `${i.fabricItem.code} ${i.fabricItem.name}` : null,
    unit: i.fabricItem?.uom?.symbol ?? 'm',
    colour: i.moLine?.color ?? null,
    style: i.moLine ? `${i.moLine.style.code} ${i.moLine.style.name}` : null,
    jobCard: i.moLine?.jobCard?.jobCardNumber ?? null,
    sizes: [...(i.moLine?.sizes ?? [])].sort((a, b) => (a.size?.sequence ?? 0) - (b.size?.sequence ?? 0)).map((z) => ({ id: z.sizeId, code: z.size?.code ?? '', ordered: z.qty })),
  }))
}

/** The lay sheet for several colours laid together: each colour's rolls and sizes, under the lay's number. */
export async function laySheetGroupData(db: Db, issueIds: string[]) {
  if (!issueIds.length) throw new AppError('Say which colours are on the lay.', 400, 'NO_COLOURS')
  const parts = []
  for (const id of issueIds) parts.push(await laySheetData(db, id))
  const mos = new Set(parts.map((p) => p.cut.moNumber))
  if (mos.size > 1) throw new AppError('A lay of several colours is one order: those issues are on different orders.', 400, 'NOT_ONE_ORDER')
  return { code: parts[0].code, colours: parts.length, parts, reasons: parts[0].reasons, secondLanguage: parts[0].secondLanguage }
}
