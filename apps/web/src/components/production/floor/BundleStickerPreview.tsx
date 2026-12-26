'use client'

import { useEffect, useState } from 'react'
import { Camera, Hand, Loader2, Printer, ScanLine, SkipForward, X } from 'lucide-react'
import { bundleTail, shortBundleNo } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { StickerFace, STICKER_FACE_CSS, type StickerPayload } from './BundleStickerFace'
import { findBundle } from './BundleScanBox'

/**
 * A bundle's sticker on the screen (24 Dec 2026, the owner: "the sticker preview on the screen must match the
 * printed one, so the user can compare them"): the very sticker the print page draws, from the same data, so a
 * phone can scan its QR from the screen. "Print" (or "Reprint") opens the print page for it alone: the same number, and
 * the print counted as a reprint when the print box opens.
 */
export function BundleStickerPreview({
  code,
  onClose,
  ask,
}: {
  code: string
  onClose: () => void
  /**
   * Shown to be scanned (24 Dec 2026): a bundle picked on the screen goes in only once this sticker — or the one on the
   * bundle — is scanned. "2 of 8" when several were picked; Skip leaves this one out; the camera reads the bundle's own.
   */
  ask?: { step: string | null; onSkip?: () => void; onCamera?: () => void; message?: string | null; manual?: ManualAdd }
}) {
  const [data, setData] = useState<{ moId: string; id: string; payload: StickerPayload } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    // The next bundle's sticker, never the last one's (or its error) while this one opens.
    setData(null)
    setError(null)
    ;(async () => {
      const found = await findBundle(code)
      if (!found.bundle) throw new ApiError(`${code} is not one bundle: scan its sticker.`, 404)
      const b = found.bundle
      const r = await api.get<{ data: StickerPayload }>(`/production/orders/${b.moId}/stickers?ids=${encodeURIComponent(b.id)}`)
      if (alive) setData({ moId: b.moId, id: b.id, payload: r.data })
    })().catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not open the sticker.'))
    return () => {
      alive = false
    }
  }, [code])

  const b = data?.payload.bundles[0]
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-label={ask ? `Scan the sticker of ${shortBundleNo(code)}` : `Sticker ${shortBundleNo(code)}`}
      onClick={onClose}
      onKeyDown={(e) => {
        // Only this preview closes, not the window behind it.
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="bg-card border-border w-full max-w-md rounded-xl border p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-3">
          {ask ? (
            <div className="min-w-0">
              <h3 className="text-primary flex items-center gap-2 text-base font-semibold">
                <ScanLine size={16} /> Scan this sticker to add {shortBundleNo(code)}
              </h3>
              <p className="text-muted-foreground text-xs">
                {ask.step ? `${ask.step} · ` : ''}Scan it here on the screen, or the sticker on the bundle.
              </p>
            </div>
          ) : (
            <h3 className="text-base font-semibold">Sticker {shortBundleNo(code)}</h3>
          )}
          <button type="button" className="btn-ghost h-8 w-8 shrink-0 justify-center p-0" onClick={onClose} aria-label={ask ? 'Stop: add nothing more' : 'Close the sticker'} autoFocus>
            <X size={16} />
          </button>
        </div>
        {ask?.message && (
          <p className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-600" role="alert">
            {ask.message}
          </p>
        )}
        {error ? (
          <p className="text-sm text-red-400">{error}</p>
        ) : !data || !b ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={14} className="animate-spin" /> Opening the sticker…
          </p>
        ) : (
          <>
            <style>{STICKER_FACE_CSS}</style>
            {/* The printed label, 75 × 50 mm, a little larger so a phone can read its QR from the screen. */}
            <div className="roll flex justify-center overflow-hidden rounded-md bg-white py-2">
              <div style={{ zoom: 1.25 }}>
                <StickerFace b={b} data={data.payload} layout="roll" />
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs">
                {b.printCount ? `Printed ${b.printCount} ${b.printCount === 1 ? 'time' : 'times'}. A reprint keeps the same number.` : 'Not printed yet.'}
              </span>
              <button
                type="button"
                className="btn-secondary h-9 shrink-0"
                onClick={() => window.open(`/print/bundles?mo=${encodeURIComponent(data.moId)}&ids=${encodeURIComponent(data.id)}`, '_blank', 'noopener')}
              >
                <Printer size={14} /> {b.printCount ? 'Reprint' : 'Print'}
              </button>
            </div>
          </>
        )}
        {ask?.manual && <ManualAddPanel key={code} code={code} manual={ask.manual} />}
        {/* Skip and the camera stay, even when this sticker cannot be shown: the bundle's own sticker still scans. */}
        {ask && (ask.onSkip || ask.onCamera) && (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {ask.onCamera && (
              <button type="button" className="btn-primary h-9" onClick={ask.onCamera}>
                <Camera size={14} /> Use camera
              </button>
            )}
            {ask.onSkip && (
              <button type="button" className="btn-secondary h-9" onClick={ask.onSkip}>
                <SkipForward size={14} /> Skip bundle
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** The reasons for adding a bundle without scanning (26 Dec 2026, the owner). Other opens a box. */
export const NO_SCAN_REASONS = ['No scanner here', 'Scanner not working', 'Sticker damaged or missing', 'Urgent'] as const
const OTHER = 'Other'

/**
 * Added without scanning (26 Dec 2026, the owner's "manual entry"): when there is no scanner or camera, or the sticker
 * cannot be read, the bundle is added from this window all the same — the same checks, the same pieces, the same
 * status as a scan — with one reason, kept in its history as "Added without scanning". One bundle, or every bundle
 * still waiting, listed before they are added. The last reason is offered again until the window is closed.
 */
export interface ManualAdd {
  /** The bundles still waiting, this one first: "Add all remaining" adds them all. */
  remaining: string[]
  /** The reason given last in this window, offered again. */
  lastWhy: string | null
  onOne: (why: string) => void
  onAll: (why: string) => void
  /** "Add" (a picking window) or "Confirm" (Confirm stickers). */
  verb?: 'Add' | 'Confirm'
}

function ManualAddPanel({ code, manual }: { code: string; manual: ManualAdd }) {
  const verb = manual.verb ?? 'Add'
  const [asking, setAsking] = useState<'one' | 'all' | null>(null)
  const known = manual.lastWhy && (NO_SCAN_REASONS as readonly string[]).includes(manual.lastWhy)
  const [why, setWhy] = useState(manual.lastWhy ? (known ? manual.lastWhy : OTHER) : '')
  const [other, setOther] = useState(manual.lastWhy && !known ? manual.lastWhy : '')
  const [tried, setTried] = useState(false)
  const reason = why === OTHER ? other.trim() : why
  const problem = !why ? 'Pick why.' : why === OTHER && other.trim().length < 3 ? 'Say why, in a few words.' : null
  const many = manual.remaining.length > 1
  const go = () => {
    if (problem) return setTried(true)
    if (asking === 'all') manual.onAll(reason)
    else manual.onOne(reason)
  }

  if (!asking) {
    return (
      <div className="border-border mt-3 space-y-2 border-t pt-3" data-manual-add>
        <p className="text-foreground text-sm font-medium">Check the bundle number and count the pieces.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary h-9" onClick={() => setAsking('one')}>
            <Hand size={14} /> {verb} without scanning
          </button>
          {many && (
            <button type="button" className="btn-secondary h-9" onClick={() => setAsking('all')}>
              {verb} all remaining without scanning ({manual.remaining.length})
            </button>
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="border-border mt-3 space-y-3 border-t pt-3" data-manual-add>
      <p className="text-foreground text-sm font-medium">
        {asking === 'all' ? `${verb} ${manual.remaining.length} bundles without scanning` : `${verb} ${shortBundleNo(code)} without scanning`}
      </p>
      {asking === 'all' && (
        <p className="text-muted-foreground text-xs" data-manual-list>
          {manual.remaining.map(bundleTail).join(', ')}
        </p>
      )}
      <fieldset>
        <legend className="form-label">Why without scanning?</legend>
        <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Why without scanning">
          {[...NO_SCAN_REASONS, OTHER].map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={why === w}
              onClick={() => setWhy(w)}
              className={`h-8 rounded-md border px-2.5 text-xs font-medium ${why === w ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'}`}
            >
              {w}
            </button>
          ))}
        </div>
        {why === OTHER && (
          <input className={`form-input mt-2 ${tried && problem ? 'border-destructive' : ''}`} value={other} maxLength={200} placeholder="Say why" onChange={(e) => setOther(e.target.value)} aria-label="Why, in words" autoFocus />
        )}
        {tried && problem && <span className="text-destructive mt-1 block text-[11px] font-medium">{problem}</span>}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary h-9" onClick={go}>
          {asking === 'all' ? `${verb} ${manual.remaining.length} bundles` : `${verb} ${bundleTail(code)}`}
        </button>
        <button type="button" className="btn-secondary h-9" onClick={() => setAsking(null)}>
          Back
        </button>
      </div>
    </div>
  )
}
