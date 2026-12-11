'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowDown, ArrowUp, Loader2, Lock } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { stickerPage } from '@/lib/stickerLink'
import { KIND_WORD, type NodeView, type StepView } from './stickerTypes'

/** One end of a step: a link to its own sticker page, or — when the person may not open it — its kind and code only. */
function Node({ n }: { n: NodeView }) {
  if (n.locked) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground" title="Your role does not open this kind">
        <Lock size={13} aria-hidden /> {KIND_WORD[n.kind]} <span className="font-mono">{n.code}</span>
      </span>
    )
  }
  return (
    <Link href={stickerPage(n.code)} className="inline-flex min-h-[44px] flex-col justify-center rounded-lg px-1 hover:bg-muted/40">
      <span className="text-sm">
        <span className="text-muted-foreground">{KIND_WORD[n.kind]} </span>
        <span className="teal-ink font-mono">{n.code}</span>
      </span>
      {n.title && <span className="text-xs text-muted-foreground">{n.title}</span>}
    </Link>
  )
}

const amount = (s: StepView) => (s.qty === null ? null : `${Number(s.qty.toFixed(3))} ${s.uom ?? ''}`.trim())

/**
 * Where a sticker came from (up) or where it went (down): the step next to it
 * first, and every step further on a tap away (R29, R30).
 */
export function Lineage({ code, dir, first }: { code: string; dir: 'up' | 'down'; first: StepView[] }) {
  const [all, setAll] = useState<StepView[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const up = dir === 'up'
  const steps = all ?? first

  const more = async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await api.get<{ data: { steps: StepView[] } }>(`/scan/${encodeURIComponent(code)}/lineage?dir=${dir}`)
      setAll(r.data.steps)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the rest. Is the API running?')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="glass-card space-y-3 p-4" aria-label={up ? 'Where it came from' : 'Where it went'}>
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        {up ? <ArrowUp size={16} className="text-primary" /> : <ArrowDown size={16} className="text-primary" />}
        {up ? 'Where it came from' : 'Where it went'}
      </h2>
      {steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{up ? 'Nothing on file before this one.' : 'Nothing made from it, and it has not gone anywhere on a document yet.'}</p>
      ) : (
        <ul className="space-y-1">
          {steps.map((s, i) => {
            const far = up ? s.parent : s.child
            const near = up ? s.child : s.parent
            return (
              <li key={`${s.parent.code}|${s.child.code}|${s.eventType}|${i}`} className="flex flex-wrap items-center gap-x-2 border-b border-border/50 py-1 last:border-0" style={{ paddingLeft: `${Math.min(s.depth - 1, 6) * 12}px` }}>
                <Node n={far} />
                <span className="text-xs text-muted-foreground">
                  {amount(s) ? `${amount(s)} ${up ? 'into' : 'from'} ` : up ? 'into ' : 'from '}
                  <span className="font-mono">{near.code}</span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
      {!all && steps.length > 0 && (
        <button type="button" className="btn-ghost min-h-[44px] text-sm" onClick={() => void more()} disabled={loading}>
          {loading ? <Loader2 size={15} className="animate-spin" /> : up ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
          {up ? 'Every step back' : 'Every step on'}
        </button>
      )}
    </section>
  )
}
