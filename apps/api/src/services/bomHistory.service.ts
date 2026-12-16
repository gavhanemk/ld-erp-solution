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
const qty = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 4 })
const pct = (v: unknown) => `${Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`
const kindWord = (k: unknown) => (k === 'LABOUR' ? 'Labour' : k === 'JOB_WORK' ? 'Job work' : 'Overhead')
const lineName = (l: Snap) => `${l?.componentItem?.code ?? l?.componentItem?.name ?? 'A component'}${l?.component ? ` (${l.component})` : ''}`
const lineKey = (l: Snap) => `${l?.componentItemId ?? ''}|${l?.component ?? ''}`
const costKey = (c: Snap) => `${c?.kind ?? ''}|${c?.name ?? ''}`

/** What changed between two snapshots of one BOM's components, in plain words. */
function lineChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  const was = new Map<string, Snap>(((before.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  const now = new Map<string, Snap>(((after.lines ?? []) as Snap[]).map((l) => [lineKey(l), l]))
  for (const [k, l] of now) {
    const old = was.get(k)
    if (!old) {
      out.push(`${lineName(l)} added: ${qty(l.qtyPerUnit)} ${l.componentItem?.uom?.symbol ?? ''} at ${rupees(l.unitCost)}`.replace(/\s+at/, ' at'))
      continue
    }
    if (Number(old.qtyPerUnit) !== Number(l.qtyPerUnit)) out.push(`${lineName(l)} · qty: ${qty(old.qtyPerUnit)} → ${qty(l.qtyPerUnit)}`)
    if (Number(old.wastagePercent ?? 0) !== Number(l.wastagePercent ?? 0)) out.push(`${lineName(l)} · wastage: ${pct(old.wastagePercent)} → ${pct(l.wastagePercent)}`)
    if (Number(old.unitCost ?? 0) !== Number(l.unitCost ?? 0)) out.push(`${lineName(l)} · rate: ${rupees(old.unitCost)} → ${rupees(l.unitCost)}`)
    const db = old.department?.name ?? null
    const da = l.department?.name ?? null
    if (db !== da) out.push(`${lineName(l)} · used by: ${db ?? 'not set'} → ${da ?? 'not set'}`)
  }
  for (const [k, l] of was) if (!now.has(k)) out.push(`${lineName(l)} removed`)
  return out
}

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
  }
  for (const [k, c] of was) if (!now.has(k)) out.push(`${kindWord(c.kind)} "${c.name}" removed`)
  return out
}

/** What changed between two snapshots of a BOM, besides its lines and cost lines. */
function bomFieldChanges(before: Snap, after: Snap): string[] {
  const out: string[] = []
  if (before.version !== after.version) out.push(`Version: ${before.version} → ${after.version}`)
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
    if (a.copiedFromId) {
      return {
        what: `Copied to v${a.version}${a.color ? ` (${a.color})` : ''} from v${a.copiedFrom?.version ?? '?'}`,
        changes: [`${a.lines.length} component${a.lines.length === 1 ? '' : 's'} carried over`],
      }
    }
    const changes = (a.lines as Snap[]).map((l) => `${lineName(l)}: ${qty(l.qtyPerUnit)} at ${rupees(l.unitCost)}`)
    if (a.routing?.code) changes.push(`Routing ${a.routing.code}`)
    if (a.notes) changes.push(`Notes: “${a.notes}”`)
    return { what: `Created as v${a.version}${a.color ? ` (${a.color})` : ''}`, changes }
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
