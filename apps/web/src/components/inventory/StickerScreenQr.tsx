'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, Layers, QrCode as QrIcon, Smartphone } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

/*
 * A sticker shown on the screen, to be scanned off it (29 Dec 2026, the owner: "what if user need to scan from screen —
 * show scanner on screen"): its own QR, the same code its label carries, big enough for the phone or a scanner to read
 * off the monitor, one at a time with Previous and Next. The old way of scanning the same sticker from the screen when
 * the label is not to hand. Laid out as the purchase windows are (the owner: "structured professional elegant"): the
 * QR beside the sticker's facts, and every sticker on the list below it, to go straight to one.
 */

export interface ScreenSticker {
  code: string
  /** What its printed label's QR carries (kept for reference; the screen always shows a link, below). */
  qr?: string
  /** Its own number, the item's code left off: "2627-00058". */
  number: string
  item: string
  qty: number
  unit: string
  rack?: string | null
  store?: string | null
  scanned?: boolean
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function StickerScreenQr({
  stickers,
  start = 0,
  onClose,
  onAllAtOnce,
}: {
  stickers: ScreenSticker[]
  start?: number
  onClose: () => void
  /** The whole list as one QR for the store phone (29 Dec 2026, the owner: bulk, not a sticker at a time). */
  onAllAtOnce?: () => void
}) {
  const [at, setAt] = useState(Math.min(start, Math.max(0, stickers.length - 1)))
  const s = stickers[at]
  const many = stickers.length > 1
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

  const fact = (label: string, value: ReactNode, wide = false) => (
    <div className={`min-w-0 ${wide ? 'col-span-2' : ''}`}>
      <dt className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground mt-1 break-words font-semibold">{value}</dd>
    </div>
  )

  return (
    <FormFrame
      icon={QrIcon}
      title="Scan from this screen"
      subtitle={many ? `Sticker ${at + 1} of ${stickers.length} · scan it with the phone or the scanner` : 'Scan it with the phone or the scanner'}
      width="max-w-2xl"
      sheet
      layer="z-[70]"
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footer={
        <>
          {many && (
            <>
              <button type="button" className="btn-secondary" onClick={() => setAt((i) => Math.max(0, i - 1))} disabled={at === 0}>
                <ChevronLeft size={15} /> Previous
              </button>
              <button type="button" className="btn-secondary" onClick={() => setAt((i) => Math.min(stickers.length - 1, i + 1))} disabled={at === stickers.length - 1} data-screen-next>
                Next <ChevronRight size={15} />
              </button>
            </>
          )}
          <button type="button" className="btn-primary" onClick={onClose}>
            Close
          </button>
        </>
      }
      footerNote={many ? 'The arrow keys ← → move between stickers.' : 'The same code as on its printed label.'}
      onClose={onClose}
    >
      {many && onAllAtOnce && (
        <div className="border-primary/30 bg-primary/5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3" data-screen-bulk>
          <span className="bg-primary/10 border-primary/20 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border">
            <Smartphone size={17} className="text-primary" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-foreground text-sm font-semibold">All {stickers.length} at once</p>
            <p className="text-muted-foreground text-[13px]">One QR for the whole list: scan it once with the store phone, collect the boxes, and issue from the phone.</p>
          </div>
          <button type="button" className="btn-primary h-9" onClick={onAllAtOnce} data-screen-bulk-open>
            <Smartphone size={15} /> One QR for all
          </button>
        </div>
      )}
      <Section
        icon={QrIcon}
        title="Sticker"
        actions={
          s.scanned ? (
            <span className="badge badge-success">
              <CheckCircle2 size={12} /> Scanned
            </span>
          ) : (
            <span className="badge badge-neutral">Not scanned yet</span>
          )
        }
      >
        <div className="grid items-center gap-6 sm:grid-cols-[auto_minmax(0,1fr)]" data-screen-sticker={s.code}>
          <div className="border-border mx-auto w-fit rounded-xl border bg-white p-2">
            {/* Always a link to the sticker's own page here (29 Dec 2026, the owner: Google Lens must open it), even when its
                older label carries only the number: Google Lens and a phone's camera open the page, after signing in;
                the ERP's own scanners read the sticker's code out of the link, as from a printed label. */}
            <QrCode text={stickerLink(typeof window !== 'undefined' ? window.location.origin : '', s.code)} forScreen={240} />
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
            {fact('Sticker no.', <span className="font-mono text-2xl tracking-wide">{s.number}</span>, true)}
            {fact('Item', s.item || '—', true)}
            {fact(
              'Quantity',
              <span className="tabular-nums">
                {fmt(s.qty)} <span className="text-muted-foreground text-sm font-normal">{s.unit}</span>
              </span>,
            )}
            {fact(s.rack ? 'Rack' : 'Store', s.rack || s.store || '—')}
          </dl>
        </div>
      </Section>

      {many && (
        <Section icon={Layers} title="All stickers on the list" actions={<span className="text-muted-foreground text-xs">{stickers.filter((x) => x.scanned).length} of {stickers.length} scanned</span>}>
          <div className="flex flex-wrap gap-2">
            {stickers.map((x, i) => (
              <button
                key={x.code}
                type="button"
                onClick={() => setAt(i)}
                aria-current={i === at}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                  i === at ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-foreground hover:border-primary/50'
                }`}
              >
                {x.scanned && <CheckCircle2 size={12} className="text-emerald-600" />}
                {x.number}
              </button>
            ))}
          </div>
        </Section>
      )}
    </FormFrame>
  )
}
