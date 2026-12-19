'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2, MapPin, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { StickerFace } from './StickerFace'
import { packWord, qtyText } from './packageTypes'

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
  mrId,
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
  onFirst,
}: {
  /** The requisition it is for: only a packet it may take is offered (its MO's brand, or central). */
  mrId: string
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
  /** Told which sticker this is (null: none), so another button can take the very same one. */
  onFirst?: (code: string | null) => void
}) {
  const [first, setFirst] = useState<First | null | undefined>(undefined)
  const tell = useRef(onFirst)
  tell.current = onFirst

  useEffect(() => {
    let live = true
    const qs = new URLSearchParams({ itemId, warehouseId, ownership, mrId, ...(ownerCustomerId ? { ownerCustomerId } : {}) })
    const found = (p: First | null) => {
      if (!live) return
      setFirst(p)
      tell.current?.(p?.code ?? null)
    }
    api
      .get<{ data: { packages: First[] } }>(`/packages/pick?${qs}`)
      .then((r) => found(r.data.packages.find((p) => p.takeFirst) ?? null))
      .catch(() => found(null))
    return () => {
      live = false
    }
  }, [mrId, itemId, warehouseId, ownership, ownerCustomerId, refreshKey])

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
      <div className="self-center sm:self-start">
        <StickerFace
          code={first.code}
          qr={first.qr}
          packType={first.packType}
          item={item}
          shade={shade}
          qty={first.qty}
          unit={unit}
          lotNo={first.lotNo}
          rack={first.rack}
          store={store}
          owner={owner}
        />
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
