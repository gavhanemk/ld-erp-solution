'use client'

import Link from 'next/link'
import { Layers, MapPin, QrCode } from 'lucide-react'
import { Timeline } from './Timeline'
import type { Step, Target } from './traceTypes'
import { stickerPage } from '@/lib/stickerLink'
import { KIND_WORD, TONE_BADGE, type Sticker } from '@/components/sticker/stickerTypes'

/** A bundle's or a lay's story (GET /api/scan/:code/story). */
export interface FloorStory {
  sticker: Omit<Sticker, 'cameFrom' | 'wentTo'>
  steps: Step[]
  bundles: Array<{ code: string; size: string | null; qty: number }>
}

/**
 * Track & trace for a bundle or a lay (docs/16 Phase 1): where its pieces are
 * now, the order it is for, a lay's bundles, and every step on the floor.
 * Where it came from and where it went are on its sticker page.
 */
export function FloorTrace({ f, open }: { f: FloorStory; open: (t: Target) => void }) {
  const s = f.sticker
  return (
    <div className="space-y-4">
      <section className="glass-card space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{KIND_WORD[s.kind]}</p>
            <h2 className="break-words font-mono text-lg font-semibold">{s.code}</h2>
            <p className="text-sm text-muted-foreground">{s.title}</p>
          </div>
          <Link href={stickerPage(s.code)} className="btn-secondary min-h-[44px]">
            <QrCode size={15} /> Sticker page
          </Link>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className={TONE_BADGE[s.tone]}>{s.status}</span>
          {s.details.map((d) => (
            <span key={d} className="badge-neutral">
              {d}
            </span>
          ))}
        </div>
        {s.holder && (
          <p className="flex items-start gap-1.5 text-sm">
            <MapPin size={14} className="mt-0.5 shrink-0 text-primary" /> {s.holder.name}
          </p>
        )}
        {s.order && (
          <p className="text-sm">
            For{' '}
            <button type="button" className="teal-ink font-mono" onClick={() => open({ kind: s.order!.kind, id: s.order!.id })}>
              {s.order.number}
            </button>
          </p>
        )}
      </section>

      {f.bundles.length > 0 && (
        <section className="glass-card space-y-2 p-4" aria-label="Bundles">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Layers size={15} className="text-primary" /> {f.bundles.length} {f.bundles.length === 1 ? 'bundle' : 'bundles'}
          </h3>
          <ul className="grid gap-1 sm:grid-cols-2">
            {f.bundles.map((b) => (
              <li key={b.code}>
                <button type="button" className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted/40" onClick={() => open({ kind: 'b', id: b.code })}>
                  <span className="teal-ink font-mono">{b.code}</span>
                  <span className="text-muted-foreground">
                    {b.size ? `${b.size} · ` : ''}
                    {b.qty} pcs
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {f.steps.length ? <Timeline steps={f.steps} /> : <p className="glass-card p-4 text-sm text-muted-foreground">Nothing has happened to it on the floor yet.</p>}
    </div>
  )
}
