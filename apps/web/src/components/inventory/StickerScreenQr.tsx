'use client'

import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, MapPin, QrCode as QrIcon } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { QrCode } from '@/components/packages/QrCode'

/*
 * A sticker shown on the screen, to be scanned off it (29 Dec 2026, the owner: "what if user need to scan from screen —
 * show scanner on screen"): its own QR, the same code its label carries, big enough for the phone or a scanner to read
 * off the monitor, one at a time with Previous and Next. The old way of scanning the same sticker from the screen when
 * the label is not to hand.
 */

export interface ScreenSticker {
  code: string
  /** Its own number, the item's code left off: "2627-00058". */
  number: string
  item: string
  qty: number
  unit: string
  rack?: string | null
  scanned?: boolean
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function StickerScreenQr({ stickers, start = 0, onClose }: { stickers: ScreenSticker[]; start?: number; onClose: () => void }) {
  const [at, setAt] = useState(Math.min(start, Math.max(0, stickers.length - 1)))
  const s = stickers[at]
  // The arrow keys move between stickers, as a slideshow.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setAt((i) => Math.min(stickers.length - 1, i + 1))
      if (e.key === 'ArrowLeft') setAt((i) => Math.max(0, i - 1))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [stickers.length])
  if (!s) return null
  return (
    <FormFrame
      icon={QrIcon}
      title="Scan from this screen"
      subtitle={`Sticker ${at + 1} of ${stickers.length} · scan it with the phone or the scanner`}
      width="max-w-md"
      layer="z-[70]"
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
      onClose={onClose}
    >
      <div className="space-y-4" data-screen-sticker={s.code}>
        <div className="mx-auto w-64 rounded-xl border border-border bg-white p-3">
          <QrCode text={s.code} margin={2} />
        </div>
        <div className="text-center">
          <p className="font-mono text-2xl font-semibold tracking-wide text-foreground">{s.number}</p>
          <p className="mt-1 text-sm text-foreground">{s.item}</p>
          <p className="mt-0.5 flex items-center justify-center gap-3 text-sm text-muted-foreground">
            <span className="font-semibold tabular-nums text-foreground">
              {fmt(s.qty)} {s.unit}
            </span>
            {s.rack && (
              <span className="flex items-center gap-0.5">
                <MapPin size={12} /> Rack {s.rack}
              </span>
            )}
            {s.scanned && <span className="badge badge-success">Scanned</span>}
          </p>
        </div>
        {stickers.length > 1 && (
          <div className="flex items-center justify-between gap-3">
            <button type="button" className="btn-secondary" onClick={() => setAt((i) => Math.max(0, i - 1))} disabled={at === 0}>
              <ChevronLeft size={15} /> Previous
            </button>
            <span className="text-xs tabular-nums text-muted-foreground">
              {at + 1} / {stickers.length}
            </span>
            <button type="button" className="btn-secondary" onClick={() => setAt((i) => Math.min(stickers.length - 1, i + 1))} disabled={at === stickers.length - 1} data-screen-next>
              Next <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
    </FormFrame>
  )
}
