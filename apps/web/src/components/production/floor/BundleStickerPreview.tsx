'use client'

import { useEffect, useState } from 'react'
import { Camera, Hand, Loader2, Printer, ScanLine, SkipForward, X, ZoomIn, ZoomOut } from 'lucide-react'
import { bundleTail, shortBundleNo } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { StickerFace, STICKER_FACE_CSS, type StickerPayload } from './BundleStickerFace'
import { findBundle } from './BundleScanBox'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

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
  // The QR alone, large: a phone or scanner reads it off a screen at once; the sticker's own is sized for paper.
  const [bigQr, setBigQr] = useState(false)

  useEffect(() => {
    let alive = true
    // The next bundle's sticker, never the last one's (or its error) while this one opens.
    setData(null)
    setError(null)
    setBigQr(false)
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
                {ask.step ? `${ask.step} · ` : ''}Scan the sticker on the bundle, or this one: press Bigger QR to scan it from the screen.
              </p>
            </div>
          ) : (
            <div className="min-w-0">
              <h3 className="text-base font-semibold">Sticker {shortBundleNo(code)}</h3>
              {/* On the screen only: the printed sticker is drawn on its own page, without it (28 Dec 2026, the owner). */}
              <p className="text-muted-foreground text-xs" data-scan-hint>
                To scan from this screen, press Bigger QR and point the phone camera or scanner at it. On paper, the QR or the barcode both work.
              </p>
            </div>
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
            {bigQr ? (
              // The QR alone on white, about 6 cm across on a laptop screen, with its code under it.
              <button
                type="button"
                className="flex w-full cursor-zoom-out flex-col items-center gap-2 rounded-md bg-white py-4"
                onClick={() => setBigQr(false)}
                title="Back to the sticker"
                data-big-qr
              >
                <QrCode text={stickerLink(data.payload.linkAddress, b.code)} size="15rem" margin={4} />
                <span className="font-mono text-sm tracking-wide text-black">{b.code}</span>
              </button>
            ) : (
              // The printed label, 75 × 50 mm, a little larger; a tap on it shows the QR large.
              <div className="roll flex cursor-zoom-in justify-center overflow-hidden rounded-md bg-white py-2" onClick={() => setBigQr(true)} title="Show the QR large, to scan from the screen">
                <div style={{ zoom: 1.25 }}>
                  <StickerFace b={b} data={data.payload} layout="roll" />
                </div>
              </div>
            )}
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs">
                {b.printCount ? `Printed ${b.printCount} ${b.printCount === 1 ? 'time' : 'times'}. A reprint keeps the same number.` : 'Not printed yet.'}
              </span>
              <span className="flex shrink-0 items-center gap-2">
              <button type="button" className="btn-secondary h-9 shrink-0" onClick={() => setBigQr((v) => !v)} aria-pressed={bigQr} data-big-qr-toggle>
                {bigQr ? <ZoomOut size={14} /> : <ZoomIn size={14} />} {bigQr ? 'Sticker' : 'Bigger QR'}
              </button>
              <button
                type="button"
                className="btn-secondary h-9 shrink-0"
                onClick={() => window.open(`/print/bundles?mo=${encodeURIComponent(data.moId)}&ids=${encodeURIComponent(data.id)}`, '_blank', 'noopener')}
              >
                <Printer size={14} /> {b.printCount ? 'Reprint' : 'Print'}
              </button>
              </span>
            </div>
          </>
        )}
        {/* Adding it without a scan, and the window's one row of actions: Skip, the camera, or the reason's Back and Add. */}
        {ask?.manual ? (
          <ManualAddPanel key={code} code={code} manual={ask.manual} onSkip={ask.onSkip} onCamera={ask.onCamera} />
        ) : (
          // Skip and the camera stay, even when this sticker cannot be shown: the bundle's own sticker still scans.
          ask &&
          (ask.onSkip || ask.onCamera) && (
            <div className="border-border mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
              {ask.onSkip && (
                <button type="button" className="btn-secondary h-9" onClick={ask.onSkip}>
                  <SkipForward size={14} /> Skip bundle
                </button>
              )}
              {ask.onCamera && (
                <button type="button" className="btn-primary h-9" onClick={ask.onCamera}>
                  <Camera size={14} /> Use camera
                </button>
              )}
            </div>
          )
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

/** A plain choice: a card-edged button. */
const PLAIN =
  'inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/60 hover:bg-primary/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'

function ManualAddPanel({ code, manual, onSkip, onCamera }: { code: string; manual: ManualAdd; onSkip?: () => void; onCamera?: () => void }) {
  const verb = manual.verb ?? 'Add'
  const [asking, setAsking] = useState<'one' | 'all' | null>(null)
  const known = manual.lastWhy && (NO_SCAN_REASONS as readonly string[]).includes(manual.lastWhy)
  const [why, setWhy] = useState(manual.lastWhy ? (known ? manual.lastWhy : OTHER) : '')
  const [other, setOther] = useState(manual.lastWhy && !known ? manual.lastWhy : '')
  const [tried, setTried] = useState(false)
  const reason = why === OTHER ? other.trim() : why
  const problem = !why ? 'Pick a reason.' : why === OTHER && other.trim().length < 3 ? 'Say why, in a few words.' : null
  const many = manual.remaining.length > 1
  const go = () => {
    if (problem) return setTried(true)
    if (asking === 'all') manual.onAll(reason)
    else manual.onOne(reason)
  }

  if (!asking) {
    return (
      <>
        <section className="border-border bg-secondary/40 mt-4 rounded-lg border p-3" data-manual-add>
          <div className="flex items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-600" aria-hidden>
              <Hand size={16} />
            </span>
            <div className="min-w-0">
              <p className="text-foreground text-sm font-semibold">No scanner? {verb} it without scanning</p>
              <p className="text-muted-foreground text-xs">Check the bundle number and count the pieces.</p>
            </div>
          </div>
          <div className="mt-3 grid gap-2">
            <button type="button" className={PLAIN} onClick={() => setAsking('one')}>
              {verb} without scanning
            </button>
            {many && (
              <button type="button" className={PLAIN} onClick={() => setAsking('all')}>
                {verb} all remaining without scanning ({manual.remaining.length})
              </button>
            )}
          </div>
        </section>
        {(onSkip || onCamera) && (
          <div className="border-border mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
            {onSkip && (
              <button type="button" className="btn-secondary h-9" onClick={onSkip}>
                <SkipForward size={14} /> Skip bundle
              </button>
            )}
            {onCamera && (
              <button type="button" className="btn-primary h-9" onClick={onCamera}>
                <Camera size={14} /> Use camera
              </button>
            )}
          </div>
        )}
      </>
    )
  }
  return (
    <>
      <section className="border-border mt-4 rounded-lg border p-3" data-manual-add>
        <p className="text-foreground text-sm font-semibold">
          {asking === 'all' ? `${verb} ${manual.remaining.length} bundles without scanning` : `${verb} ${shortBundleNo(code)} without scanning`}
        </p>
        {asking === 'all' && (
          <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed" data-manual-list>
            {manual.remaining.map(bundleTail).join(', ')}
          </p>
        )}
        <p className="text-muted-foreground mt-3 text-xs font-medium" id="no-scan-reason">
          Reason
        </p>
        <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="radiogroup" aria-labelledby="no-scan-reason" aria-label="Why without scanning">
          {[...NO_SCAN_REASONS, OTHER].map((w) => {
            const on = why === w
            return (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setWhy(w)}
                className={`flex min-h-10 items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm leading-snug transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  on ? 'border-primary bg-primary/5 text-foreground font-medium' : 'border-border bg-card text-foreground hover:border-primary/50'
                }`}
              >
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-primary' : 'border-muted-foreground/40'}`} aria-hidden>
                  {on && <span className="bg-primary h-2 w-2 rounded-full" />}
                </span>
                {w}
              </button>
            )
          })}
        </div>
        {why === OTHER && (
          <input className={`form-input mt-2 ${tried && problem ? 'border-destructive' : ''}`} value={other} maxLength={200} placeholder="Say why" onChange={(e) => setOther(e.target.value)} aria-label="Why, in words" autoFocus />
        )}
        {tried && problem && <p className="text-destructive mt-1.5 text-xs font-medium">{problem}</p>}
      </section>
      <div className="border-border mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        <button type="button" className="btn-secondary h-9" onClick={() => setAsking(null)}>
          Back
        </button>
        <button type="button" className="btn-primary h-9" onClick={go}>
          <Hand size={14} /> {asking === 'all' ? `${verb} ${manual.remaining.length} bundles` : `${verb} ${bundleTail(code)}`}
        </button>
      </div>
    </>
  )
}
