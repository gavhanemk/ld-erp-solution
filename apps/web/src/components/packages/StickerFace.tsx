'use client'

import { QrCode } from './QrCode'
import { packLabel, qtyText } from './packageTypes'

/**
 * A package sticker as printed, drawn on screen (19 Dec 2026, the owner: the
 * sticker on the material and the sticker on the screen must be the same):
 * white, black ink, its number across the top with what it is, its QR on the
 * left, then the item, how much is in it, its lot and rack and store. The QR
 * text is the server's `qr` — built by the label printer's own rule — so a
 * phone or scanner reading it off the screen opens exactly what reading the
 * roll does.
 */
export function StickerFace({
  code,
  qr,
  packType,
  item,
  shade,
  qty,
  unit,
  lotNo,
  rack,
  store,
  owner,
  qrSize = '132px',
}: {
  code: string
  /** What the printed QR carries; the bare code when the server sent none. */
  qr?: string | null
  packType: string
  item: string
  shade?: string | null
  qty: number
  unit: string
  lotNo?: string | null
  rack?: string | null
  store?: string | null
  /** A customer's material says so across the top, as the printed one does. */
  owner?: string | null
  qrSize?: string
}) {
  return (
    <div className="w-full max-w-[320px] shrink-0 rounded-md border-2 border-black bg-white p-2 text-black shadow-sm" aria-label={`Sticker ${code}`}>
      {owner && <div className="-mx-2 -mt-2 mb-1.5 rounded-t-[3px] bg-black px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Job Work In · {owner}</div>}
      <div className="flex items-baseline justify-between gap-2 border-b border-black pb-1">
        <span className="break-all font-mono text-[13px] font-bold leading-tight">{code}</span>
        <span className="shrink-0 text-[10px] font-bold uppercase">{packLabel(packType)}</span>
      </div>
      <div className="mt-2 flex gap-2.5">
        <div className="shrink-0">
          <QrCode text={qr || code} size={qrSize} />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="line-clamp-2 text-[13px] font-bold leading-tight">{item}</div>
          {shade && <div className="text-[11px] font-semibold leading-tight">{shade}</div>}
          <div className="text-2xl font-extrabold leading-none">
            {qtyText(qty)} <span className="text-sm font-bold">{unit}</span>
          </div>
          {lotNo && <div className="break-all text-[11px] font-bold leading-tight">Lot {lotNo}</div>}
          {rack && <div className="text-[11px] font-bold leading-tight">Rack {rack}</div>}
          {store && <div className="text-[11px] leading-tight">{store}</div>}
        </div>
      </div>
    </div>
  )
}
