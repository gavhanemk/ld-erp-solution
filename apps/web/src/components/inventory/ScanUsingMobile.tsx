'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, Loader2, Smartphone, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { QrCode } from '@/components/packages/QrCode'

interface Session {
  url: string
  expiresInMinutes: number
  mintedAt: number
}

/**
 * "Scan using Mobile" (18 Dec 2026, the owner: a desk with no camera should
 * not stop scanning). A QR for a phone to open this one requisition's own
 * scan-and-issue page (/m/issue/:mrId) under a short-lived session — the
 * phone becomes the scanner, the desk stays the screen watching it happen.
 * While the panel is open, `onPoll` is called every few seconds so whatever
 * the phone issues shows up here without anyone touching refresh.
 */
export function ScanUsingMobile({ mrId, onPoll }: { mrId: string; onPoll: () => void }) {
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const onPollRef = useRef(onPoll)
  onPollRef.current = onPoll

  useEffect(() => {
    if (!open) return
    const id = setInterval(() => onPollRef.current(), 4000)
    return () => clearInterval(id)
  }, [open])

  const start = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.post<{ data: { code: string; mrNumber: string; expiresInMinutes: number } }>(`/inventory/requisitions/${mrId}/mobile-session`, {})
      const url = `${window.location.origin}/m/issue/${mrId}?s=${encodeURIComponent(res.data.code)}`
      setSession({ url, expiresInMinutes: res.data.expiresInMinutes, mintedAt: Date.now() })
      setOpen(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start a phone session. Try again.')
    } finally {
      setLoading(false)
    }
  }

  const copy = async () => {
    if (!session) return
    try {
      await navigator.clipboard.writeText(session.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // The link is still shown to copy by hand.
    }
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" className="btn-secondary h-9" onClick={() => void start()} disabled={loading}>
          {loading ? <Loader2 size={15} className="animate-spin" /> : <Smartphone size={15} />} Scan using Mobile
        </button>
        {error && (
          <span className="flex items-center gap-1.5 text-xs text-red-500">
            <AlertTriangle size={13} /> {error}
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="flex flex-wrap items-start gap-4">
        <div className="shrink-0 rounded-lg border border-border bg-white p-3">
          <QrCode text={session!.url} size="176px" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Smartphone size={15} className="text-primary" /> Issue from your phone
          </p>
          {/* Two scans, two cameras — said as two steps, so the phone's Camera app is never
              pointed at a roll (the owner, 19 Dec 2026: that opened a sign-in page instead). */}
          <ol className="mt-1.5 space-y-1 text-sm text-foreground">
            <li>
              <span className="font-semibold">1.</span> Point your phone's Camera at this QR — the requisition opens on the phone.
            </li>
            <li>
              <span className="font-semibold">2.</span> On the phone, press <span className="font-semibold">Scan sticker</span> and point it at the roll or box.
            </li>
          </ol>
          <p className="mt-1 text-xs text-muted-foreground">Each sticker comes out of stock here too, straight away. This QR works for {session!.expiresInMinutes} minutes.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground">{session!.url}</code>
            <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => void copy()}>
              {copied ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
        <button type="button" className="btn-ghost ml-auto h-8 px-2 text-xs" onClick={() => setOpen(false)}>
          <X size={14} /> Done
        </button>
      </div>
    </div>
  )
}
