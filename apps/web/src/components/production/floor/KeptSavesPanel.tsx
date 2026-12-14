'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CloudOff, Loader2, Send, X } from 'lucide-react'
import { forget, keptSaves, onKeptSavesChange, sendWaiting, type KeptSave } from '@/lib/offlineSaves'

/**
 * Saves kept on this phone with no signal (docs/16 Phase 7): how many wait,
 * sent by themselves when the signal returns (or now, by hand), and any the
 * server refused when they arrived, with why, until they are read.
 */
export function KeptSavesPanel({ onSent }: { onSent: (message: string) => void }) {
  const [saves, setSaves] = useState<KeptSave[]>([])
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(() => void keptSaves().then(setSaves), [])

  const send = useCallback(async () => {
    setBusy(true)
    try {
      const { sent, refused } = await sendWaiting()
      if (sent || refused) onSent(`${sent ? `${sent} ${sent === 1 ? 'save' : 'saves'} from this phone sent` : ''}${sent && refused ? '; ' : ''}${refused ? `${refused} could not be saved: see below` : ''}.`)
    } finally {
      setBusy(false)
      refresh()
    }
  }, [onSent, refresh])

  useEffect(() => {
    refresh()
    const stop = onKeptSavesChange(refresh)
    // Sent when the signal returns, on opening, and every half minute while any wait.
    const online = () => void send()
    window.addEventListener('online', online)
    void send()
    const tick = window.setInterval(() => {
      if (!navigator.onLine) return
      void keptSaves().then((all) => {
        if (all.some((x) => x.status === 'waiting')) void send()
      })
    }, 30_000)
    return () => {
      stop()
      window.removeEventListener('online', online)
      window.clearInterval(tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const waiting = saves.filter((x) => x.status === 'waiting')
  const refused = saves.filter((x) => x.status === 'refused')
  if (!saves.length) return null
  return (
    <div className="space-y-2" data-kept-saves>
      {waiting.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <p className="text-foreground flex items-start gap-2">
              <CloudOff size={16} className="mt-0.5 shrink-0 text-amber-500" />
              {waiting.length} {waiting.length === 1 ? 'save is' : 'saves are'} kept on this phone, waiting for the signal.
            </p>
            <button type="button" className="btn-secondary min-h-[36px] shrink-0 px-3 text-xs" onClick={() => void send()} disabled={busy}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send now
            </button>
          </div>
          <ul className="text-muted-foreground mt-1 space-y-0.5 text-xs">
            {waiting.map((x) => (
              <li key={x.id}>{x.label}</li>
            ))}
          </ul>
        </div>
      )}
      {refused.length > 0 && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm" data-could-not-save>
          <p className="flex items-start gap-2 font-medium text-red-400">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> Could not save
          </p>
          <ul className="mt-1 space-y-1.5">
            {refused.map((x) => (
              <li key={x.id} className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="text-foreground block text-xs font-medium">{x.label}</span>
                  <span className="block text-xs text-red-400">{x.message}</span>
                </span>
                <button type="button" className="btn-ghost min-h-[36px] shrink-0 px-2 text-xs" onClick={() => void forget(x.id)} aria-label={`Dismiss ${x.label}`}>
                  <X size={14} /> Read
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
