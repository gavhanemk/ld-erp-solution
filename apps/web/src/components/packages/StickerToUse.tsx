'use client'

import { useEffect, useState } from 'react'
import { Loader2, MapPin, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { QrCode } from './QrCode'
import { packLabel, packWord, qtyText } from './packageTypes'

/** The one packet FIFO lets go next, as /packages/pick sends it. */
interface First {
  id: string
  code: string
  /** Its printed sticker's QR text, word for word. */
  qr?: string
  qty: number
  initialQty: number
  packType: string
  rack: string | null
  lotNo: string | null
  receivedOn: string
  days: number
  opened: boolean
  takeFirst: boolean
}

const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const ago = (days: number) => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`)

/**
 * The sticker of the roll or box to use first, on screen (19 Dec 2026, the
 * owner: the sticker on the material and the one on the screen must be the
 * same). Its QR carries exactly what the printed one does — the server builds
 * both with the label printer's own rule — so a phone scanning this screen
 * opens the very packet that scanning the roll does. Beside it, what the store
 * needs to fetch it: how much is left in it, where it is and when it came in;
 * and "Use this" for the desk, which takes it into the issue step above the
 * same as scanning it. FIFO picks it: the packet that came in earliest.
 */
export function StickerToUse({
  itemId,
  warehouseId,
  ownership,
  ownerCustomerId,
  item,
  shade,
  unit,
  store,
  owner,
  refreshKey,
  onUse,
}: {
  itemId: string
  warehouseId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  item: string
  /** A fabric's "Design No: 1164 · Colour: Navy". */
  shade?: string | null
  unit: string
  store: string
  /** The customer, for a customer's material: said on the sticker, as printed. */
  owner?: string | null
  /** Changes when the stock may have: the packet is looked up again. */
  refreshKey: string | number
  onUse: (code: string) => void
}) {
  const [first, setFirst] = useState<First | null | undefined>(undefined)

  useEffect(() => {
    let live = true
    const qs = new URLSearchParams({ itemId, warehouseId, ownership, ...(ownerCustomerId ? { ownerCustomerId } : {}) })
    api
      .get<{ data: { packages: First[] } }>(`/packages/pick?${qs}`)
      .then((r) => live && setFirst(r.data.packages.find((p) => p.takeFirst) ?? null))
      .catch(() => live && setFirst(null))
    return () => {
      live = false
    }
  }, [itemId, warehouseId, ownership, ownerCustomerId, refreshKey])

  if (first === undefined) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-3 text-xs text-muted-foreground">
        <Loader2 size={13} className="animate-spin" /> Finding the sticker to use first for {item}…
      </div>
    )
  }
  // No packet with a sticker here: nothing to show; the typed quantity route covers loose stock.
  if (!first) return null

  const kind = packWord(first.packType).toLowerCase()
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-start">
      {/* The sticker as printed: white, black ink, its number across the top, its QR on the left. */}
      <div className="w-full max-w-[320px] shrink-0 self-center rounded-md border-2 border-black bg-white p-2 text-black shadow-sm sm:self-start" aria-label={`Sticker ${first.code}`}>
        {owner && <div className="-mx-2 -mt-2 mb-1.5 rounded-t-[3px] bg-black px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Job Work In · {owner}</div>}
        <div className="flex items-baseline justify-between gap-2 border-b border-black pb-1">
          <span className="break-all font-mono text-[13px] font-bold leading-tight">{first.code}</span>
          <span className="shrink-0 text-[10px] font-bold uppercase">{packLabel(first.packType)}</span>
        </div>
        <div className="mt-2 flex gap-2.5">
          <div className="shrink-0">
            <QrCode text={first.qr ?? first.code} size="132px" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="line-clamp-2 text-[13px] font-bold leading-tight">{item}</div>
            {shade && <div className="text-[11px] font-semibold leading-tight">{shade}</div>}
            <div className="text-2xl font-extrabold leading-none">
              {qtyText(first.qty)} <span className="text-sm font-bold">{unit}</span>
            </div>
            {first.lotNo && <div className="break-all text-[11px] font-bold leading-tight">Lot {first.lotNo}</div>}
            {first.rack && <div className="text-[11px] font-bold leading-tight">Rack {first.rack}</div>}
            <div className="text-[11px] leading-tight">{store}</div>
          </div>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge-success whitespace-nowrap text-[11px]">Use first</span>
          <span className="text-sm font-semibold text-foreground">
            {item}
            {shade && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{shade}</span>}
          </span>
        </div>
        <div className="grid max-w-2xl grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <div>
            <div className="text-xs text-muted-foreground">Sticker no.</div>
            <div className="break-all font-mono text-xs font-semibold text-foreground">{first.code}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Left in it</div>
            <div className="font-semibold text-foreground">
              {qtyText(first.qty)} {unit}
              {first.opened && <span className="font-normal text-muted-foreground"> of {qtyText(first.initialQty)}</span>}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Where</div>
            <div className="text-foreground">
              {store}
              {first.rack ? (
                <span className="ml-1 inline-flex items-center gap-0.5">
                  · <MapPin size={12} className="text-muted-foreground" /> Rack {first.rack}
                </span>
              ) : (
                <span className="warn-text ml-1">· no rack</span>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Came in</div>
            <div className="text-foreground">
              {day(first.receivedOn)} <span className="text-muted-foreground">({ago(first.days)})</span>
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The same sticker as on the {kind}. Scan it — here on the screen with a phone, or on the {kind} itself — or press <b>Use this {kind}</b>.
        </p>
        <button type="button" className="btn-primary h-10" onClick={() => onUse(first.code)}>
          <ScanLine size={15} /> Use this {kind}
        </button>
      </div>
    </div>
  )
}
