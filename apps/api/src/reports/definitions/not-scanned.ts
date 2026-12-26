import { shortBundleNo } from '@ld-erp/shared'
import type { Panel, ReportDefinition } from '../types'
import { dateRangeFilters, istDayEnd, istDayStart, periodLabel } from './shared'
import { manualWhy } from '../../services/sticker/floorCapture'

/** What a floor entry did, in the floor's words. */
const DID: Record<string, string> = {
  RECEIVE: 'Received',
  EXCESS: 'Received',
  DISPATCH: 'Sent',
  PROCESS: 'Work recorded',
  DECIDE: 'Decided',
  REWORK_DONE: 'Rework done',
  VENDOR_RETURN: 'Back from the unit',
  PACK: 'Packed',
  SIZE_CHANGE: 'Size changed',
  REGROUP: 'Wash lot closed',
  SPLIT: 'Split',
}

type Row = { date: Date; user: string; stage: string; did: string; mo: string; bundle: string; reason: string; document: string; status: string }

/**
 * Added without scanning (26 Dec 2026, the owner: "no approval is needed; give the production manager a list"):
 * every bundle added to a floor window, or a sticker confirmed, without a scan — newest first, with who, at which
 * stage, when, and the reason given. Read from the floor's own entries and the bundles' history; nothing is
 * stored for it.
 */
export const notScanned: ReportDefinition = {
  id: 'not-scanned',
  module: 'production',
  title: 'Added Without Scanning',
  description:
    'Every bundle added to a floor window, or sticker confirmed, without a scan: who did it, at which stage, when, and why — newest first, for the production manager to look over.',
  filters: [
    ...dateRangeFilters,
    { key: 'user', label: 'User', type: 'text', help: 'Part of a name.' },
    { key: 'stage', label: 'Stage', type: 'text', help: 'Part of a stage name: Stitching, Fusing…' },
    { key: 'q', label: 'Bundle or order', type: 'text', help: 'A bundle or an order number.' },
  ],
  columns: [
    { key: 'date', label: 'Date & time', type: 'date', width: 18 },
    { key: 'user', label: 'User', type: 'text', width: 20 },
    { key: 'stage', label: 'Stage', type: 'text', width: 16 },
    { key: 'did', label: 'What', type: 'text', width: 18 },
    { key: 'bundle', label: 'Bundle', type: 'text', width: 16 },
    { key: 'mo', label: 'MO', type: 'text', width: 18 },
    { key: 'reason', label: 'Reason', type: 'text', width: 26 },
    { key: 'document', label: 'Card', type: 'text', width: 18 },
    { key: 'status', label: 'Now', type: 'text', width: 16 },
  ],
  pivot: { rows: ['user', 'stage'], values: [], slicers: ['reason', 'did'], note: 'Bundles added without scanning, by user and stage.' },

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : new Date(0)
    const to = params.to ? istDayEnd(params.to) : new Date()
    const has = (v: string, want: unknown) => !want || v.toLowerCase().includes(String(want).trim().toLowerCase())

    // Floor entries with a bundle added without scanning (their "how added" holds a MANUAL value).
    const events = await tx.$queryRawUnsafe<
      Array<{ id: string; type: string; at: Date; addedHow: Record<string, unknown>; step: string; fromStep: string | null; user: string; mo: string; card: string | null; undone: boolean }>
    >(
      `SELECT e.id, e.type::text AS type, e."createdAt" AS at, e."addedHow" AS "addedHow", s.name AS step, fs.name AS "fromStep", u.name AS "user",
              m."moNumber" AS mo, t."transferNumber" AS card, (e."reversedAt" IS NOT NULL) AS undone
         FROM wip_events e
         JOIN mo_steps s ON s.id = e."stepId"
         JOIN users u ON u.id = e."createdById"
         JOIN manufacturing_orders m ON m.id = e."moId"
         LEFT JOIN process_transfers t ON t.id = e."transferId"
         LEFT JOIN mo_steps fs ON fs.id = t."fromStepId"
        WHERE e."addedHow" IS NOT NULL AND e."addedHow"::text LIKE '%"MANUAL"%' AND e."createdAt" >= $1 AND e."createdAt" <= $2
        ORDER BY e."createdAt" DESC
        LIMIT 5000`,
      from,
      to,
    )
    const ids = [...new Set(events.flatMap((e) => Object.entries(e.addedHow ?? {}).filter(([, v]) => manualWhy(v)).map(([id]) => id)))]
    // Stickers confirmed without a scan on Confirm stickers: from the bundles' history.
    const confirms = await tx.auditLog.findMany({
      where: { entityType: 'ProductionBundle', createdAt: { gte: from, lte: to }, after: { path: ['how'], equals: 'MANUAL' } },
      orderBy: { createdAt: 'desc' },
      take: 5000,
      select: { entityId: true, createdAt: true, after: true, user: { select: { name: true } } },
    })
    const bundles = new Map(
      (
        await tx.productionBundle.findMany({
          where: { id: { in: [...new Set([...ids, ...confirms.map((c) => c.entityId)])] } },
          select: { id: true, code: true, confirmedHow: true, mo: { select: { moNumber: true } }, moLine: { select: { jobCard: { select: { jobCardNumber: true } } } } },
        })
      ).map((b) => [b.id, b]),
    )

    const rows: Row[] = []
    for (const e of events) {
      for (const [bundleId, v] of Object.entries(e.addedHow ?? {})) {
        const why = manualWhy(v)
        const b = bundles.get(bundleId)
        if (!why || !b) continue
        // A send is filed under the stage it goes to: it is the sending stage's work.
        const sent = e.type === 'DISPATCH'
        rows.push({
          date: e.at,
          user: e.user,
          stage: sent ? (e.fromStep ?? e.step) : e.step,
          did: sent ? `Sent to ${e.step}` : (DID[e.type] ?? e.type),
          mo: e.mo,
          bundle: shortBundleNo(b.code),
          reason: why,
          document: e.card ?? '',
          status: e.undone ? 'Undone' : b.confirmedHow === 'SCANNED' ? 'Scanned since' : 'Not scanned',
        })
      }
    }
    for (const c of confirms) {
      const b = bundles.get(c.entityId)
      if (!b) continue
      rows.push({
        date: c.createdAt,
        user: c.user.name,
        stage: 'Confirm stickers',
        did: 'Sticker confirmed',
        mo: b.mo.moNumber,
        bundle: shortBundleNo(b.code),
        reason: ((c.after as { why?: string } | null)?.why ?? '').trim() || 'No reason given',
        document: b.moLine.jobCard?.jobCardNumber ?? '',
        status: b.confirmedHow === 'SCANNED' ? 'Scanned since' : 'Not scanned',
      })
    }
    const kept = rows
      .filter((r) => has(r.user, params.user) && has(r.stage, params.stage) && (has(r.bundle, params.q) || has(r.mo, params.q)))
      .sort((a, b) => b.date.getTime() - a.date.getTime())
    const capped = kept.slice(0, rowCap)
    const rank = (key: 'user' | 'stage' | 'reason') => {
      const m = new Map<string, number>()
      for (const r of capped) m.set(r[key], (m.get(r[key]) ?? 0) + 1)
      return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 10)
    }
    const panels: Panel[] = [
      { title: 'By user', question: 'ranking', format: 'integer', points: rank('user') },
      { title: 'By stage', question: 'ranking', format: 'integer', points: rank('stage') },
      { title: 'By reason', question: 'composition', format: 'integer', points: rank('reason') },
    ]
    const users = new Set(capped.map((r) => r.user)).size
    return {
      rows: capped,
      totalRows: kept.length > capped.length ? kept.length : undefined,
      analysis: {
        headline: capped.length
          ? `${capped.length} ${capped.length === 1 ? 'bundle' : 'bundles'} added without scanning in ${periodLabel(params) || 'everything on record'}, by ${users} ${users === 1 ? 'user' : 'users'}.`
          : 'No bundle added without scanning for these filters.',
        kpis: [
          { label: 'Without scanning', value: capped.length, format: 'integer', basis: 'bundles, newest first' },
          { label: 'Users', value: users, format: 'integer', basis: 'who added them' },
          { label: 'Not scanned yet', value: capped.filter((r) => r.status === 'Not scanned').length, format: 'integer', basis: 'no real scan of the sticker since', tone: capped.some((r) => r.status === 'Not scanned') ? 'warn' : 'good' },
        ],
        exceptions: [],
        panels: panels.filter((p) => p.points.length),
        insights: [],
        caveats: [
          'No approval is needed to add a bundle without scanning: every rule of the window still applies, and this list is for looking over.',
          '"Scanned since": the bundle’s sticker has been scanned for real after it was added without scanning.',
        ],
      },
    }
  },
}
