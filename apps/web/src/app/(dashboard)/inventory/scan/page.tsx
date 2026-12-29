'use client'

import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Filter, History, Loader2, MapPin, Package, Tags, X } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { stickerPage } from '@/lib/stickerLink'
import { itemShade, type ShadeFields } from '@/lib/items'
import { StickerFinder, StickerScanner } from '@/components/packages/StickerSearch'
import { PackageCard } from '@/components/packages/PackageCard'
import { RackInput, useRacks } from '@/components/packages/RackInput'
import { qtyText, type PackageDetail } from '@/components/packages/packageTypes'
import { GarmentCard, looksLikeGarment, type GarmentDetail } from '@/components/packages/GarmentCard'
import { CartonCard, looksLikeCarton } from '@/components/inventory/cartons/CartonCard'
import type { Carton } from '@/components/inventory/cartons/cartonTypes'
import { StickerStock } from '@/components/packages/StickerStock'

/** Where it came from, where it went and its whole history: the sticker's own page. */
function StickerPageLink({ code }: { code: string }) {
  return (
    <div className="flex justify-center sm:justify-end">
      <Link href={stickerPage(code)} className="btn-ghost text-sm">
        <History size={15} /> Sticker page: where it came from and went
      </Link>
    </div>
  )
}

/** A phone, where the page is one narrow column: what was scanned is brought to the top of it. */
const narrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches

/** What was scanned, with its sticker-page link: above it on a desk, under it on a phone so the card comes first. */
function Opened({ link, children }: { link: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="order-last md:order-first">{link}</div>
      {children}
    </div>
  )
}

/** A sticker just scanned onto a rack. */
interface PutAway extends ShadeFields {
  id: string
  code: string
  item: string
  qty: number
  unit: string
  store: string
  rack: string
  was: string | null
  changed: boolean
}

/**
 * The store's one screen for a sticker: scan it, see what it is, act on it.
 *
 * Built for a phone held in one hand as much as a desk with a scanner gun:
 * one box that takes the scan, big type, big buttons, and the next scan ready
 * as soon as the last one is done.
 *
 * With a rack typed in, scanning puts stock away instead: every sticker
 * scanned goes on that rack, one after another.
 */
function ScanScreen() {
  const params = useSearchParams()
  const router = useRouter()
  const [pkg, setPkg] = useState<PackageDetail | null>(null)
  // A garment's own tag (G-…) rather than a package of stock (PK-…).
  const [garment, setGarment] = useState<GarmentDetail | null>(null)
  const [carton, setCarton] = useState<Carton | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // Putting away: the rack, and what has gone on it this time.
  const mayPutAway = can('inventory', 'edit')
  const racks = useRacks()
  const [rack, setRack] = useState('')
  const [putAway, setPutAway] = useState<PutAway[]>([])
  const [focusKey, setFocusKey] = useState(0)
  const onRack = rack.trim()
  // The dropdowns for finding stickers by what is known of them.
  const [finding, setFinding] = useState(false)
  // On a phone, finding by details and putting stock on a rack fold away under "More ways".
  const [moreWays, setMoreWays] = useState(false)

  const find = useCallback(
    async (code: string) => {
      // The phone's issue QR: its list opens, to collect and issue the boxes (29 Dec 2026, the owner).
      if (code.startsWith('/inventory/issue-pick?')) {
        router.push(code)
        return
      }
      setBusy(true)
      setError(null)
      setMessage(null)
      try {
        if (onRack) {
          const res = await api.post<{ message: string; data: PutAway }>('/packages/put-away', { code, rack: onRack })
          setPkg(null)
          setGarment(null)
          setPutAway((p) => [res.data, ...p.filter((x) => x.id !== res.data.id)].slice(0, 50))
          setMessage(res.message)
        } else if (looksLikeCarton(code)) {
          const res = await api.get<{ data: Carton }>(`/fg-cartons/scan/${encodeURIComponent(code)}`)
          setPkg(null)
          setGarment(null)
          setCarton(res.data)
          router.replace(`/inventory/scan?code=${res.data.code}`, { scroll: false })
        } else {
          if (looksLikeGarment(code)) {
            try {
              const res = await api.get<{ data: GarmentDetail }>(`/garments/scan/${encodeURIComponent(code)}`)
              setPkg(null)
              setCarton(null)
              setGarment(res.data)
              router.replace(`/inventory/scan?code=${res.data.code}`, { scroll: false })
              return
            } catch (err) {
              // Shaped like a piece's code but no piece has it (a customer's barcode): looked up as any other code.
              if (!(err instanceof ApiError) || err.status !== 404) throw err
            }
          }
          let res: { data: PackageDetail }
          try {
            res = await api.get<{ data: PackageDetail }>(`/packages/scan/${encodeURIComponent(code)}`)
          } catch (err) {
            // Not a store sticker: a bundle, a lay, a document or a link to one opens its own sticker page.
            if (!(err instanceof ApiError) || err.status !== 404) throw err
            const any = await api.get<{ data: { code: string; kind?: string; screen?: string | null } }>(`/scan/${encodeURIComponent(code)}`)
            // A requisition's QR (28 Dec 2026): straight to its issue window, all its materials there to issue.
            if (any.data.kind === 'DOCUMENT' && any.data.screen?.startsWith('/inventory/requisitions?process=')) {
              router.push(any.data.screen)
              return
            }
            router.push(stickerPage(any.data.code))
            return
          }
          setGarment(null)
          setCarton(null)
          setPkg(res.data)
          router.replace(`/inventory/scan?code=${res.data.code}`, { scroll: false })
        }
      } catch (err) {
        setPkg(null)
        setGarment(null)
        setCarton(null)
        setError(err instanceof ApiError ? err.message : 'Could not look that up. Is the API running?')
        if (onRack) navigator.vibrate?.([80, 60, 80])
      } finally {
        setBusy(false)
      }
    },
    [router, onRack],
  )

  // Opened from a link to one package.
  const linked = params.get('code')
  useEffect(() => {
    if (linked && linked !== pkg?.code && linked !== garment?.code && linked !== carton?.code) void find(linked)
    // Only when the link changes, not after every action on the package.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked])

  const stopPutAway = () => {
    setRack('')
    setPutAway([])
    setMessage(null)
    setError(null)
    setFocusKey((k) => k + 1)
  }

  // What was just scanned, on a phone: brought to the top of the screen, details first (owner, 19 Dec 2026).
  const opened = pkg?.id ?? garment?.id ?? carton?.id ?? null
  useEffect(() => {
    if (!opened || !narrow()) return
    const t = window.setTimeout(() => document.getElementById('scan-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
    return () => window.clearTimeout(t)
  }, [opened])

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">Scan</h1>
          {/* On a phone the button below says it all; the long line is for the desk. */}
          <p className="page-subtitle hidden sm:block">
            Scan any sticker: a package to issue, move or split it; a garment, carton, bundle, lay or document number to see where it came from and where it went
          </p>
        </div>
        {/* The Stickers tab above already leads there on a phone. */}
        <Link href="/inventory/packages" className="btn-ghost hidden sm:inline-flex">
          <Tags size={15} /> Stickers
        </Link>
      </div>

      {/* Above the cards after it, so the list of matches under the box is never drawn beneath them. */}
      <div className="glass-card relative z-20 space-y-3 p-4">
        <StickerScanner
          onCode={(c) => void find(c)}
          busy={busy}
          focusKey={focusKey}
          status={onRack ? 'IN_STOCK' : 'ALL'}
          placeholder={onRack ? `Scan stickers for rack ${onRack}, or type the item, lot or challan` : undefined}
          cameraLabel={opened ? 'Scan next sticker' : undefined}
        />
        {/* On a phone: the other ways to find a sticker, and putting stock on a rack, fold away. */}
        {!onRack && (
          <button
            type="button"
            className="flex w-full items-center justify-center gap-1.5 text-sm font-medium text-muted-foreground sm:hidden"
            onClick={() => setMoreWays((x) => !x)}
            aria-expanded={moreWays}
          >
            {moreWays ? <ChevronUp size={15} /> : <ChevronDown size={15} />} {moreWays ? 'Fewer options' : 'More: find by details, put on a rack'}
          </button>
        )}
        <div className={`${moreWays || onRack ? 'space-y-3' : 'hidden'} sm:block sm:space-y-3`}>
        {!onRack && (
          <button type="button" className={`h-8 px-2.5 text-xs ${finding ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => setFinding((x) => !x)} aria-expanded={finding}>
            <Filter size={14} /> {finding ? 'Hide find by details' : "Don't know the number? Find by details"}
          </button>
        )}
        {mayPutAway && (
          <div className={`flex flex-wrap items-center gap-2 rounded-lg border p-2.5 ${onRack ? 'border-primary/50 bg-primary/5' : 'border-dashed border-border'}`}>
            <MapPin size={16} className="shrink-0 text-primary" />
            <span className="text-sm font-medium text-foreground">Putting stock on a rack?</span>
            <RackInput
              value={rack}
              onChange={setRack}
              racks={racks}
              className="form-input h-9 w-32"
              placeholder="e.g. B-3"
              label="Rack to put stock on"
              // Done typing: back to the scan box for the stickers.
              onEnter={() => setFocusKey((k) => k + 1)}
            />
            {onRack ? (
              <>
                <span className="text-sm text-foreground">
                  Every sticker scanned now goes on rack <span className="font-semibold">{onRack}</span>.
                </span>
                <button type="button" className="btn-ghost ml-auto h-9" onClick={stopPutAway}>
                  <X size={15} /> Done
                </button>
              </>
            ) : (
              <span className="text-xs text-muted-foreground">Type the rack, then scan each sticker on it.</span>
            )}
          </div>
        )}
        </div>
      </div>

      {/* A sticker opened from the list: brought into view, below a list that can be long. */}
      {finding && !onRack && (
        <StickerFinder
          onOpen={(code) =>
            void find(code).then(() => window.setTimeout(() => document.getElementById('scan-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60))
          }
        />
      )}

      {busy && !pkg && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 size={16} className="animate-spin" /> {onRack ? 'Putting it on the rack…' : 'Looking it up…'}
        </p>
      )}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/5 p-4 text-red-400">
          <AlertTriangle size={20} className="mt-0.5 shrink-0" />
          <p className="text-base">{error}</p>
        </div>
      )}
      {message && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-emerald-600">
          <CheckCircle2 size={20} className="mt-0.5 shrink-0" />
          <p className="text-base font-medium">{message}</p>
        </div>
      )}

      {/* Clear of the phone's top bar when brought into view. */}
      <div id="scan-result" className="scroll-mt-20 sm:scroll-mt-4" />
      {onRack ? (
        putAway.length > 0 && (
          <div className="glass-card overflow-hidden p-0">
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <MapPin size={16} className="text-primary" />
              <h3 className="text-sm font-semibold text-foreground">Put away just now ({putAway.length})</h3>
            </div>
            <div className="divide-y divide-border/60">
              {putAway.map((p) => (
                <div key={p.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm">
                  <Link href={`/inventory/scan?code=${p.code}`} onClick={stopPutAway} className="font-mono font-semibold text-primary hover:underline">
                    {p.code}
                  </Link>
                  <span className="min-w-0 flex-1 text-foreground">
                    {p.item}{' '}
                    <span className="text-muted-foreground">
                      {itemShade(p) ? `· ${itemShade(p)} ` : ''}· {qtyText(p.qty)} {p.unit} · {p.store}
                    </span>
                  </span>
                  <span className="font-semibold text-foreground">
                    Rack {p.rack}
                    {p.was && p.was !== p.rack && <span className="font-normal text-muted-foreground"> (was {p.was})</span>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )
      ) : carton ? (
        <Opened link={<StickerPageLink code={carton.code} />}>
          <CartonCard key={carton.id} c={carton} />
        </Opened>
      ) : garment ? (
        <Opened link={<StickerPageLink code={garment.code} />}>
          <GarmentCard key={garment.id} g={garment} onChange={setGarment} onDone={setMessage} />
        </Opened>
      ) : pkg ? (
        <Opened link={<StickerPageLink code={pkg.code} />}>
          <PackageCard key={pkg.id} pkg={pkg} onChange={setPkg} onDone={setMessage} />
        </Opened>
      ) : (
        !busy && (
          // Nothing scanned yet: what is on the racks, to browse and open without a scanner.
          <div className="space-y-2">
            <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
              <Package size={16} className="shrink-0" />
              <span>
                Scan the QR on a box, roll or carton — with a scanner gun just scan, on a phone press{' '}
                <span className="font-semibold text-foreground">Scan sticker</span>. Or pick a packet from the stock below.
              </span>
            </p>
            <StickerStock
              onOpen={(code) => {
                void find(code)
                document.getElementById('scan-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
            />
          </div>
        )
      )}
    </div>
  )
}

export default function ScanPage() {
  return (
    <Suspense fallback={null}>
      <ScanScreen />
    </Suspense>
  )
}
