'use client'

import Link from 'next/link'
import { AlertTriangle, BadgeCheck, CircleDashed, Layers, MapPin } from 'lucide-react'
import { shortBundleNo } from '@ld-erp/shared'
import type { BundlePage } from './stickerTypes'

/*
 * A bundle on its page, phone first (Step 1 of the after-cutting work, 24 Dec 2026): each place that holds its
 * pieces — who has them, since when, the due date or "Out for N days", days late — then its lot and rolls, its
 * sticker, and the pieces rejected (Repair and Replace come with Step 6).
 */

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null)
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

export function BundleFacts({ b }: { b: BundlePage }) {
  return (
    <section className="glass-card space-y-4 p-4" aria-label="The bundle">
      {b.places.length > 0 && (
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
          <p className={`flex items-start gap-1.5 text-sm ${b.sticker.how ? 'text-emerald-500' : 'warn-text'}`} data-bundle-sticker>
            {b.sticker.how ? <BadgeCheck size={14} className="mt-0.5 shrink-0" /> : <CircleDashed size={14} className="mt-0.5 shrink-0" />}
            <span>
              {b.sticker.how === 'SCANNED' ? `Confirmed by scan${b.sticker.at ? ` on ${day(b.sticker.at)}` : ''}${b.sticker.by ? ` by ${b.sticker.by}` : ''}` : b.sticker.words}
            </span>
          </p>
          <p className="text-muted-foreground text-xs">
            {b.sticker.printCount ? `Printed ${b.sticker.printCount} ${b.sticker.printCount === 1 ? 'time' : 'times'}${b.sticker.lastPrintedAt ? `, last ${day(b.sticker.lastPrintedAt)}` : ''}` : 'Not printed yet'}
          </p>
        </div>
      </div>

      {b.rejected.length > 0 && (
        <div className="border-border rounded-lg border p-3" data-bundle-rejected>
          <p className="warn-text flex items-center gap-1.5 text-sm font-medium">
            <AlertTriangle size={14} /> Rejected
          </p>
          <ul className="mt-1 text-sm">
            {b.rejected.map((r) => (
              <li key={r.step}>
                {r.qty} pcs at {r.step}
                {r.causedAt?.length ? <span className="text-muted-foreground"> · caused at {r.causedAt.join(', ')}</span> : null}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground mt-1 text-xs">Rejected pieces stay rejected until someone repairs or replaces them.</p>
        </div>
      )}
    </section>
  )
}
