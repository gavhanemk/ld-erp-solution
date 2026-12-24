'use client'

import { useEffect, useState } from 'react'
import { Loader2, Printer, X } from 'lucide-react'
import { shortBundleNo } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { StickerFace, STICKER_FACE_CSS, type StickerPayload } from './BundleStickerFace'
import { findBundle } from './BundleScanBox'

/**
 * A bundle's sticker on the screen (24 Dec 2026, the owner: "the sticker preview on the screen must match the
 * printed one, so the user can compare them"): the very sticker the print page draws, from the same data, so a
 * phone can scan its QR from the screen. "Print again" opens the print page for it alone: the same number, and
 * the print counted as a reprint when the print box opens.
 */
export function BundleStickerPreview({ code, onClose }: { code: string; onClose: () => void }) {
  const [data, setData] = useState<{ moId: string; id: string; payload: StickerPayload } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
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
      aria-label={`Sticker ${shortBundleNo(code)}`}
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
          <h3 className="text-base font-semibold">Sticker {shortBundleNo(code)}</h3>
          <button type="button" className="btn-ghost h-8 w-8 justify-center p-0" onClick={onClose} aria-label="Close the sticker" autoFocus>
            <X size={16} />
          </button>
        </div>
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
                {b.printCount ? `Printed ${b.printCount} ${b.printCount === 1 ? 'time' : 'times'} so far.` : 'Not printed yet.'} Printing again keeps the same number.
              </span>
              <button
                type="button"
                className="btn-secondary h-9 shrink-0"
                onClick={() => window.open(`/print/bundles?mo=${encodeURIComponent(data.moId)}&ids=${encodeURIComponent(data.id)}`, '_blank', 'noopener')}
              >
                <Printer size={14} /> Print again
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
