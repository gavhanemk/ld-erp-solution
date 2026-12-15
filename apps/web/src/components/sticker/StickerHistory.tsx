'use client'

import { useEffect, useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Timeline } from '@/components/trace/Timeline'
import type { Step } from '@/components/trace/traceTypes'
import type { Sticker } from './stickerTypes'

/**
 * A sticker's history (R29), with the Timeline Track & trace uses: a store
 * sticker's and a garment's are Track & trace's own stories, a bundle's and a
 * lay's are read off the floor ledger. Other kinds have none of their own.
 */
export function StickerHistory({ s }: { s: Sticker }) {
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const url =
    s.kind === 'PACKAGE'
      ? `/trace/package/${s.id}`
      : s.kind === 'GARMENT'
        ? `/trace/garment/${encodeURIComponent(s.code)}`
        : s.kind === 'BUNDLE' || s.kind === 'LAY' || s.kind === 'WASH_LOT'
          ? `/scan/${encodeURIComponent(s.code)}/story`
          : null

  useEffect(() => {
    if (!url) return
    let gone = false
    setSteps(null)
    setError(null)
    api
      .get<{ data: { steps?: Step[]; timeline?: Step[] } }>(url)
      .then((r) => !gone && setSteps(r.data.steps ?? r.data.timeline ?? []))
      .catch((err) => !gone && setError(err instanceof ApiError ? err.message : 'Could not load its history. Is the API running?'))
    return () => {
      gone = true
    }
  }, [url])

  if (!url) return null
  if (error) {
    return (
      <section className="glass-card p-4" aria-label="History">
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      </section>
    )
  }
  if (!steps) {
    return (
      <section className="glass-card flex items-center gap-2 p-4 text-sm text-muted-foreground" aria-label="History">
        <Loader2 size={15} className="animate-spin" /> Loading its history…
      </section>
    )
  }
  if (!steps.length) {
    return (
      <section className="glass-card flex items-center gap-2 p-4 text-sm text-muted-foreground" aria-label="History">
        <History size={15} /> Nothing has happened to it yet.
      </section>
    )
  }
  return <Timeline steps={steps} newestFirst />
}
