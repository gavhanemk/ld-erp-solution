import type { Prisma, PrismaClient } from '@prisma/client'

/**
 * A BOM's change log: who changed what on it, and when, in plain words, read
 * from the audit trail (the owner, 16 Dec 2026: "who updated what and when,
 * every change made in BOM should get logged properly"). Every save keeps
 * the whole BOM as it was and as it became; here the two are compared, so
 * one entry says what: a component added, a rate changed, a reworked
 * costing, approved, priced, copied to a new version, made obsolete.
 */

type Db = PrismaClient | Prisma.TransactionClient
// A saved snapshot: the BOM as the audit row kept it (JSON), or as Prisma returned it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Snap = Record<string, any>

const asObj = (v: unknown): Snap | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Snap) : null)
const isBom = (s: Snap | null): s is Snap => !!s && typeof s.version === 'string' && Array.isArray(s.lines)

const rupees = (v: unknown) => `₹${Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
/** A material's rate: "no rate" when none was typed (30 Dec 2026: no rate is filled by itself). */
const lineRate = (v: unknown) => (v == null || v === '' ? 'no rate' : rupees(v))
const qty = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 4 })
const pct = (v: unknown) => `${Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`
const kindWord = (k: unknown) => (k === 'LABOUR' ? 'Labour' : k === 'JOB_WORK' ? 'Job work' : 'Overhead')
// A line's colours (21 Dec 2026): none = every colour. Snapshots from before had none, and read as common.
const coloursOf = (l: Snap) => ((l?.colors ?? []) as unknown[]).map((c) => String(c ?? '').trim()).filter(Boolean)
const colourWords = (l: Snap) => (coloursOf(l).length ? coloursOf(l).join(', ') : 'all colours')
const lineName = (l: Snap) =>
  `${l?.componentItem?.code ?? l?.componentItem?.name ?? 'A component'}${l?.component ? ` (${l.component})` : ''}${coloursOf(l).length ? ` for ${coloursOf(l).join(', ')}` : ''}`
// Item and part, then its colours: one fabric for WHITE and another line of it for YELLOW are two lines.
const partKey = (l: Snap) => `${l?.componentItemId ?? ''}|${l?.component ?? ''}`
const lineKey = (l: Snap) => `${partKey(l)}|${coloursOf(l).map((c) => c.toLowerCase()).sort().join('+')}`
const costKey = (c: Snap) => `${c?.kind ?? ''}|${c?.name ?? ''}`

/** What changed on one line kept between two snapshots. */
function fieldChanges(old: Snap, l: Snap): string[] {
  const out: string[] = []
  if (Number(old.qtyPerUnit) !== Number(l.qtyPerUnit)) out.push(`${lineName(l)} · qty: ${qty(old.qtyPerUnit)} → ${qty(l.qtyPerUnit)}`)
  if (Number(old.wastagePercent ?? 0) !== Number(l.wastagePercent ?? 0)) out.push(`${lineName(l)} · wastage: ${pct(old.wastagePercent)} → ${pct(l.wastagePercent)}`)
  if (Number(old.unitCost ?? 0) !== Number(l.unitCost ?? 0)) out.push(`${lineName(l)} · rate: ${lineRate(old.unitCost)} → ${lineRate(l.unitCost)}`)
  const db = old.department?.name ?? null
  const da = l.department?.name ?? null
  if (db !== da) out.push(`${lineName(l)} · used by: ${db ?? 'not set'} → ${da ?? 'not set'}`)
  return out
}

/** What changed between two snapshots of one BOM's components, in plain words. */
function lineChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  const was = new Map<string, Snap>(((before.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  const now = new Map<string, Snap>(((after.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  const newOnes = [...now].filter(([k]) => !was.has(k)).map(([, l]) => l)
  const goneOnes = [...was].filter(([k]) => !now.has(k)).map(([, l]) => l)
  // A line whose colours alone changed (all colours → WHITE): its item and part once on each side,
  // read as that change rather than a removal and an addition. Old snapshots have no colours, so none pair.
  const pairOf = new Map<Snap, Snap>()
  for (const l of newOnes) {
    const gone = goneOnes.filter((r) => partKey(r) === partKey(l))
    if (gone.length === 1 && newOnes.filter((a) => partKey(a) === partKey(l)).length === 1) pairOf.set(l, gone[0])
  }
  const paired = new Set(pairOf.values())
  for (const [k, l] of now) {
    const old = was.get(k)
    const recoloured = pairOf.get(l)
    if (old) out.push(...fieldChanges(old, l))
    else if (recoloured) out.push(`${lineName({ ...l, colors: [] })} · colours: ${colourWords(recoloured)} → ${colourWords(l)}`, ...fieldChanges(recoloured, l))
    else out.push(`${lineName(l)} added: ${qty(l.qtyPerUnit)} ${l.componentItem?.uom?.symbol ?? ''} at ${lineRate(l.unitCost)}`.replace(/\s+at/, ' at'))
  }
  for (const [k, l] of was) if (!now.has(k) && !paired.has(l)) out.push(`${lineName(l)} removed`)
  return out
}

const jobWorkerWord = (c: Snap) => c.supplier?.name ?? (c.supplierId ? 'a job worker' : 'none')

/** What changed between two snapshots of one BOM's labour, job work and overhead rows. */
function costLineChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  const was = new Map<string, Snap>(((before.costLines ?? []) as Snap[]).map((c) => [costKey(c), c]))
  const now = new Map<string, Snap>(((after.costLines ?? []) as Snap[]).map((c) => [costKey(c), c]))
  for (const [k, c] of now) {
    const old = was.get(k)
    if (!old) {
      out.push(`${kindWord(c.kind)} "${c.name}" added: ${rupees(c.amount)} a piece`)
      continue
    }
    if (Number(old.amount) !== Number(c.amount)) out.push(`${kindWord(c.kind)} "${c.name}": ${rupees(old.amount)} → ${rupees(c.amount)} a piece`)
    // Job work (30 Dec 2026): who does it is part of the costing too.
    if ((old.supplierId ?? null) !== (c.supplierId ?? null)) out.push(`${kindWord(c.kind)} "${c.name}": job worker ${jobWorkerWord(old)} → ${jobWorkerWord(c)}`)
  }
  for (const [k, c] of was) if (!now.has(k)) out.push(`${kindWord(c.kind)} "${c.name}" removed`)
  return out
}

/** What changed between two snapshots of a BOM, besides its lines and cost lines. */
function bomFieldChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  if (before.version !== after.version) out.push(`Version: ${before.version} → ${after.version}`)
  // A draft's colours changed (21 Dec 2026): the colours added and those taken off, by name.
  const bomColours = (s: Snap) => [s.color, ...(s.colors ?? [])].map((c: unknown) => String(c ?? '').trim()).filter((c: string, i: number, arr: string[]) => c && arr.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i)
  const cb = bomColours(before)
  const ca = bomColours(after)
  const added = ca.filter((c: string) => !cb.some((x: string) => x.toLowerCase() === c.toLowerCase()))
  const dropped = cb.filter((c: string) => !ca.some((x: string) => x.toLowerCase() === c.toLowerCase()))
  if (added.length) out.push(`Colour${added.length === 1 ? '' : 's'} added: ${added.join(', ')}`)
  if (dropped.length) out.push(`Colour${dropped.length === 1 ? '' : 's'} taken off: ${dropped.join(', ')}`)
  const rb = before.routing?.code ?? null
  const ra = after.routing?.code ?? null
  if (rb !== ra) out.push(!ra ? `Routing ${rb} taken off` : !rb ? `Routing set: ${ra}` : `Routing: ${rb} → ${ra}`)
  const sb = before.baseSize?.label ?? before.baseSize?.code ?? null
  const sa = after.baseSize?.label ?? after.baseSize?.code ?? null
  if (sb !== sa) out.push(`Base size: ${sb ?? 'none'} → ${sa ?? 'none'}`)
  const nb = String(before.notes ?? '').trim()
  const na = String(after.notes ?? '').trim()
  if (nb !== na) out.push(!nb ? `Notes added: “${na}”` : !na ? `Notes cleared (they said “${nb}”)` : `Notes: “${nb}” → “${na}”`)
  if (Boolean(before.isActive) !== Boolean(after.isActive)) out.push(after.isActive ? 'Offered again' : 'Taken off the dropdown')
  return out
}

/** One audit entry, in a few words: what happened, and the details under it. */
function describe(action: string, beforeRaw: unknown, afterRaw: unknown): { what: string; changes: string[] } {
  const b = asObj(beforeRaw)
  const a = asObj(afterRaw)

  if (action === 'CREATE' && isBom(a)) {
    // Every colour it is for, not only the first (22 Dec 2026).
    const made = [a.color, ...(a.colors ?? [])].filter((v: unknown, i: number, arr: unknown[]) => v && arr.indexOf(v) === i)
    const forColours = made.length ? ` (${made.join(', ')})` : ''
    if (a.copiedFromId) {
      return {
        what: `Copied to v${a.version}${forColours} from v${a.copiedFrom?.version ?? '?'}`,
        changes: [`${a.lines.length} component${a.lines.length === 1 ? '' : 's'} carried over`],
      }
    }
    const changes = (a.lines as Snap[]).map((l) => `${lineName(l)}: ${qty(l.qtyPerUnit)} at ${lineRate(l.unitCost)}`)
    if (a.routing?.code) changes.push(`Routing ${a.routing.code}`)
    if (a.notes) changes.push(`Notes: “${a.notes}”`)
    return { what: `Created as v${a.version}${forColours}`, changes }
  }

  if (action === 'APPROVE' && isBom(a)) {
    const colours = [a.color, ...(a.colors ?? [])].filter((v: unknown, i: number, arr: unknown[]) => v && arr.indexOf(v) === i)
    return { what: `Approved${colours.length ? ` for ${colours.join(', ')}` : ''}`, changes: [] }
  }

  // The side effects of another colour or version being approved, written against this BOM's own record.
  if (action === 'UPDATE' && a && 'replacedBy' in a) {
    return { what: 'Made obsolete', changes: ['A newer version was approved for its colour'] }
  }
  if (action === 'UPDATE' && b && a && 'gaveUpTo' in a) {
    const was = (b.colors ?? []) as string[]
    const left = (a.colors ?? []) as string[]
    const gone = was.filter((c) => !left.includes(c))
    return { what: `Colour${gone.length === 1 ? '' : 's'} split off`, changes: [`Stayed approved for ${left.join(', ') || 'none'}; ${gone.join(', ') || 'the rest'} moved to a different version`] }
  }

  if (isBom(b) && isBom(a)) {
    const changes = [...bomFieldChanges(b, a), ...lineChanges(b, a), ...costLineChanges(b, a)]
    // Price by colour (21 Dec 2026): each colour's own price, or back to one price for every colour.
    const ownPrices = (s: Snap) =>
      ((s.colourCosts ?? []) as Snap[]).filter((c) => c.sellingPrice != null).map((c) => `${c.colour}: ${rupees(c.sellingPrice)}${c.marginPercent != null ? `, ${pct(c.marginPercent)} margin` : ''}`)
    const pb = ownPrices(b)
    const pa = ownPrices(a)
    if (changes.length === 0 && pb.join('|') !== pa.join('|')) {
      return pa.length
        ? { what: 'Priced by colour', changes: pa }
        : { what: `Priced at ${rupees(a.sellingPrice)} for every colour${a.marginPercent != null ? `, ${pct(a.marginPercent)} margin` : ''}`, changes: ['Each colour’s own price taken off'] }
    }
    // A save from the price route touches only the commercial fields — told apart from a content edit.
    if (changes.length === 0 && (Number(b.sellingPrice ?? -1) !== Number(a.sellingPrice ?? -1) || Number(b.marginPercent ?? -1) !== Number(a.marginPercent ?? -1))) {
      return { what: `Priced at ${rupees(a.sellingPrice)}${a.marginPercent != null ? `, ${pct(a.marginPercent)} margin` : ''}`, changes: [] }
    }
    return { what: 'Edited', changes: changes.length ? changes : ['Saved, nothing changed'] }
  }

  if (action === 'DELETE') return { what: a && a.deleted ? 'Deleted for good' : 'Made obsolete', changes: [] }

  return { what: action === 'CREATE' ? 'Created' : 'Updated', changes: [] }
}

/** This BOM's own change log, newest first. */
export async function bomHistory(db: Db, bomId: string) {
  const logs = await db.auditLog.findMany({
    where: { entityType: 'BOM', entityId: bomId },
    select: { id: true, action: true, before: true, after: true, createdAt: true, user: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  return logs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, ...describe(l.action, l.before, l.after) }))
}
