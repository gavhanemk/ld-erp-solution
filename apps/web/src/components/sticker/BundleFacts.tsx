'use client'

import Link from 'next/link'
import { AlertTriangle, BadgeCheck, CircleDashed, Layers, MapPin, Package, Scissors, Wrench } from 'lucide-react'
import { shortBundleNo } from '@ld-erp/shared'
import { mayReplaceCutRole } from '@ld-erp/shared'
import { can, currentUser } from '@/lib/api'
import type { BundlePage } from './stickerTypes'

/*
 * A bundle on its page, phone first (Step 1 of the after-cutting work, 24 Dec 2026): each place that holds its
 * pieces — who has them, since when, the due date or "Out for N days", days late — then its lot and rolls, its
 * sticker, and the pieces rejected — with Repair and Replace (Step 6), which open the floor's own windows.
 */

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null)
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

export function BundleFacts({ b }: { b: BundlePage }) {
  const id = b.id
  // Repair: Decide on the check's sheet, set to repair; Replace: the cutting issue, for this bundle's size and pieces.
  const floorLink = (stepId: string, ask: Record<string, string>) => `/production/floor?${new URLSearchParams({ card: b.card!.jobCardId!, step: stepId, ...ask })}`
  const mayRepair = !!id && !!b.card?.jobCardId && can('production', 'edit')
  const mayReplace = !!id && !!b.card?.jobCardId && !!b.card.cuttingStepId && (can('production', 'approve') || mayReplaceCutRole((currentUser() as { role?: string } | null)?.role)) && (b.replacement?.left ?? 0) > 0
  const packed = b.packed ?? []
  // Cut against now (26 Dec 2026, the owner): "Cut 15 = 10 now + 5 moved to B002", "20 now = cut 15 + 5 from B001".
  const pc = b.pieces
  const link = (code: string) => (
    <Link className="text-primary underline" href={`/s/${encodeURIComponent(code)}`}>
      {shortBundleNo(code)}
    </Link>
  )
  return (
    <section className="glass-card space-y-4 p-4" aria-label="The bundle">
      {pc && (pc.out.length > 0 || pc.in.length > 0) && (
        <div className="space-y-0.5 text-sm" data-bundle-pieces>
          {pc.out.length > 0 && (
            <p>
              Cut {pc.cut} = {pc.now} now
              {pc.out.map((m) => (
                <span key={`o${m.code}${m.size}${m.qty}`}>
                  {' '}
                  + {m.qty} moved to {link(m.code)} (size {m.size})
                </span>
              ))}
              {pc.cut - pc.now - pc.out.reduce((s, m) => s + m.qty, 0) + pc.in.reduce((s, m) => s + m.qty, 0) > 0 && ' + the rest sent on, packed or lost, below'}.
            </p>
          )}
          {pc.in.length > 0 && (
            <p>
              {pc.now} now = cut {pc.cut}
              {pc.in.map((m) => (
                <span key={`i${m.code}${m.size}${m.qty}`}>
                  {' '}
                  + {m.qty} from {link(m.code)} (size {m.size})
                </span>
              ))}
              .
            </p>
          )}
        </div>
      )}
      {(b.places.length > 0 || packed.length > 0) && (
        <div>
          <p className="text-muted-foreground mb-2 text-xs font-medium uppercase tracking-wide">Where its pieces are</p>
          <ul className="divide-border divide-y" data-bundle-places>
            {b.places.map((p, i) => (
              <li key={`${p.step}-${p.bucket}-${i}`} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <MapPin size={14} className="text-primary shrink-0" /> {p.qty} pcs {p.place}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {[p.holder ? `With ${p.holder}` : null, p.card ? `on ${p.card}` : null, p.since ? `since ${day(p.since)}` : null].filter(Boolean).join(' · ') || 'No card or holder recorded'}
                  </p>
                </div>
                <div className="text-right text-xs">
                  {p.daysLate ? (
                    <span className="badge-warning">
                      {days(p.daysLate)} late · due {day(p.due)}
                    </span>
                  ) : p.due ? (
                    <span className="badge-neutral">Due {day(p.due)}</span>
                  ) : p.away && p.days != null ? (
                    <span className="badge-info">Out for {days(p.days)}</span>
                  ) : p.days != null ? (
                    <span className="text-muted-foreground">{p.days ? `${days(p.days)} here` : 'Since today'}</span>
                  ) : null}
                </div>
              </li>
            ))}
            {/* Packed (Step 7): the carton each part went into, opening the carton's own page. */}
            {packed.map((p) => (
              <li key={`${p.receipt}-${p.grade}`} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2" data-bundle-packed>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <Package size={14} className="shrink-0 text-emerald-500" /> {p.qty} pcs packed{p.grade === 'B' ? ' as B-grade' : ''}{' '}
                    {p.carton ? (
                      <>
                        in{' '}
                        <Link href={`/s/${encodeURIComponent(p.carton)}`} className="teal-ink font-mono">
                          {p.carton}
                        </Link>
                      </>
                    ) : (
                      'into stock'
                    )}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {p.receipt} · {day(p.on)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {b.rebundledInto.length > 0 && (
        <p className="text-sm">
          <Layers size={14} className="text-primary mr-1.5 inline" />
          Re-bundled in wash lot {b.rebundledInto[0].lot} into{' '}
          {b.rebundledInto.map((x, i) => (
            <span key={x.code}>
              {i > 0 && ', '}
              <Link href={`/s/${encodeURIComponent(x.code)}`} className="teal-ink font-mono">
                {shortBundleNo(x.code)}
              </Link>
            </span>
          ))}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <p className="text-muted-foreground text-xs">Fabric lot</p>
          <p className="text-sm">{b.lot ?? 'Not recorded'}</p>
        </div>
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs">Rolls of its lay</p>
          {b.rolls.length ? (
            <p className="flex flex-wrap gap-1 text-sm">
              {b.rolls.map((r) => (
                <Link key={r} href={`/s/${encodeURIComponent(r)}`} className="teal-ink font-mono text-xs">
                  {r}
                </Link>
              ))}
            </p>
          ) : (
            <p className="text-muted-foreground text-sm">Rolls not recorded for this lay</p>
          )}
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Sticker</p>
          <p className={`flex items-start gap-1.5 text-sm ${b.sticker.how === 'MANUAL' ? 'text-amber-600' : b.sticker.how ? 'text-emerald-500' : 'warn-text'}`} data-bundle-sticker>
            {b.sticker.how ? <BadgeCheck size={14} className="mt-0.5 shrink-0" /> : <CircleDashed size={14} className="mt-0.5 shrink-0" />}
            <span>
              {b.sticker.how === 'SCANNED'
                ? `Confirmed by scan${b.sticker.at ? ` on ${day(b.sticker.at)}` : ''}${b.sticker.by ? ` by ${b.sticker.by}` : ''}`
                : b.sticker.how === 'MANUAL'
                  ? // Not scanned (26 Dec 2026): why, who and when; the first real scan makes it "Confirmed by scan".
                    `Confirmed without scan${b.sticker.why ? `: ${b.sticker.why}` : ''}${b.sticker.at ? ` · ${day(b.sticker.at)}` : ''}${b.sticker.by ? ` by ${b.sticker.by}` : ''}`
                  : b.sticker.words}
            </span>
          </p>
          <p className="text-muted-foreground text-xs">
            {b.sticker.printCount ? `Printed ${b.sticker.printCount} ${b.sticker.printCount === 1 ? 'time' : 'times'}${b.sticker.lastPrintedAt ? `, last ${day(b.sticker.lastPrintedAt)}` : ''}` : 'Not printed yet'}
          </p>
        </div>
      </div>

      {(b.splitFrom || (b.splitInto?.length ?? 0) > 0) && (
        <p className="text-sm" data-bundle-split>
          {b.splitFrom && (
            <>
              Split from{' '}
              <Link className="text-primary underline" href={`/s/${encodeURIComponent(b.splitFrom)}`}>
                {shortBundleNo(b.splitFrom)}
              </Link>
              .{' '}
            </>
          )}
          {(b.splitInto?.length ?? 0) > 0 && (
            <>
              Split into{' '}
              {b.splitInto!.map((x, i) => (
                <span key={x.code}>
                  {i ? ', ' : ''}
                  <Link className="text-primary underline" href={`/s/${encodeURIComponent(x.code)}`}>
                    {shortBundleNo(x.code)}
                  </Link>{' '}
                  ({x.qty} pcs)
                </span>
              ))}
              .
            </>
          )}
        </p>
      )}
      {b.replaces && (
        <p className="text-sm" data-bundle-replaces>
          Cut to replace rejected pieces of{' '}
          <Link className="text-primary underline" href={`/s/${encodeURIComponent(b.replaces)}`}>
            {shortBundleNo(b.replaces)}
          </Link>
          .
        </p>
      )}
      {b.rejected.length > 0 && (
        <div className="border-border rounded-lg border p-3" data-bundle-rejected>
          <p className="warn-text flex items-center gap-1.5 text-sm font-medium">
            <AlertTriangle size={14} /> Rejected
          </p>
          <ul className="mt-1 text-sm">
            {b.rejected.map((r) => (
              <li key={r.step} className="py-0.5">
                {r.qty} pcs at {r.step}
                {r.causedAt?.length ? <span className="text-muted-foreground"> · caused at {r.causedAt.join(', ')}</span> : null}
                {(mayRepair || mayReplace) && r.stepId && (
                  <span className="mt-1.5 flex flex-wrap gap-2">
                    {mayRepair && (
                      <Link className="btn-secondary min-h-[40px] px-3 text-sm" href={floorLink(r.stepId, { repair: id!, ...(r.causedAtIds?.length === 1 ? { by: r.causedAtIds[0] } : {}) })}>
                        <Wrench size={14} /> Repair
                      </Link>
                    )}
                    {mayReplace && (
                      <Link className="btn-secondary min-h-[40px] px-3 text-sm" href={floorLink(b.card!.cuttingStepId!, { replace: id!, qty: String(Math.min(r.qty, b.replacement!.left)) })}>
                        <Scissors size={14} /> Replace
                      </Link>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {!!b.replacement?.cutting.length && (
            <p className="mt-1 text-sm">Being cut again: {b.replacement.cutting.map((c) => `${c.qty} pcs on ${c.cutOrderNumber}`).join(', ')}.</p>
          )}
          {!!b.replacement?.bundles.length && (
            <p className="mt-1 text-sm">
              Replaced by{' '}
              {b.replacement.bundles.map((x, i) => (
                <span key={x.code}>
                  {i ? ', ' : ''}
                  <Link className="text-primary underline" href={`/s/${encodeURIComponent(x.code)}`}>
                    {shortBundleNo(x.code)}
                  </Link>{' '}
                  ({x.qty} pcs)
                </span>
              ))}
              .
            </p>
          )}
          <p className="text-muted-foreground mt-1 text-xs">Rejected pieces stay rejected until someone repairs or replaces them.</p>
        </div>
      )}
    </section>
  )
}
