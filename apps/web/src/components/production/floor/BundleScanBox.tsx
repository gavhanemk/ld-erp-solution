'use client'

import { useCallback, useRef, useState } from 'react'
import { CheckCircle2, Info, MapPin } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Scanner } from '@/components/packages/Scanner'

/** A scanned bundle, and where every piece of it is now (GET /production/bundles/scan). */
export interface ScannedBundle {
  id: string
  code: string
  qty: number
  moId: string
  moNumber: string
  soId: string | null
  moLineId: string
  styleId: string
  color: string
  style: string
  /** The order line's own item, when it is for a sales order line. */
  itemId: string | null
  jobCard: { id: string; jobCardNumber: string } | null
  sizeId: string | null
  size: string | null
  places: Array<{
    stepId: string
    step: string
    vendorId: string | null
    vendor: string | null
    bucket: string
    qty: number
    sizes: Array<{ sizeId: string | null; qty: number }>
    since: string | null
  }>
  /** Its cut receipt was undone: none of it can be sent (24 Dec 2026). */
  cancelled?: boolean
  /** Where it is, in one sentence (R21). */
  where: string
}

/** A bundle a short number fits (MO0001-B001, or B001 within the window's order), to pick from. */
export interface BundleMatch {
  code: string
  qty: number
  moNumber: string
  style: string
  color: string
  size: string | null
}

/**
 * Looks a scanned or typed bundle up. Typed short (MO0001-B001, as the sticker prints it large), the server
 * finds the one it fits, or gives the ones it fits to pick from. Refused with the server's words when it is
 * not a bundle's.
 */
export async function lookUpBundle(code: string, moId?: string): Promise<ScannedBundle> {
  const r = await findBundle(code, moId)
  if (r.bundle) return r.bundle
  throw new ApiError(`${code} fits ${r.matches.length} bundles: scan the sticker, or type the full number.`, 409)
}

export async function findBundle(code: string, moId?: string): Promise<{ bundle: ScannedBundle | null; matches: BundleMatch[] }> {
  const q = `code=${encodeURIComponent(code)}${moId ? `&moId=${encodeURIComponent(moId)}` : ''}`
  const r = await api.get<{ data: ScannedBundle | null; matches?: BundleMatch[] }>(`/production/bundles/scan?${q}`)
  return { bundle: r.data, matches: r.matches ?? [] }
}

type Note = { tone: 'ok' | 'info' | 'warn'; text: string }

/**
 * The scan box of a floor window (docs/16 R20–R22). A bundle that is here —
 * one of the window's rows — is added; scanned again, it is added once and
 * the box says so. One that is not here is refused with where it is: "B004 is
 * at Embroidery with Ambika Embroidery, sent 3 Dec. It has not come back yet."
 * The window posts through the floor's own services; the scan only picks.
 */
export function BundleScanBox({
  rows,
  moId,
  scanned,
  onAdd,
  what = 'this window',
  onUnknown,
}: {
  rows: Array<{ id: string; code: string }>
  /** The window's order: a bundle of another order is refused as such. */
  moId?: string
  scanned: Set<string>
  onAdd: (rowId: string) => void
  /** "this card", "this count": in the messages. */
  what?: string
  /**
   * A bundle that is not one of the rows: the window may take it itself (FG In adds what it has
   * ready). Return words to show, or null to refuse it with where it is.
   */
  onUnknown?: (b: ScannedBundle) => Note | null | Promise<Note | null>
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  // A short number that fits several bundles: the ones it fits, to pick from.
  const [matches, setMatches] = useState<BundleMatch[]>([])
  // After each scan the cursor goes back to the box, so the next sticker scans straight in (24 Dec 2026).
  const [focusKey, setFocusKey] = useState(0)

  const handle = async (raw: string) => {
    const code = raw.trim().toUpperCase()
    if (!code) return
    setMatches([])
    setFocusKey((k) => k + 1)
    const add = (row: { id: string; code: string }) => {
      if (scanned.has(row.id)) return setNote({ tone: 'info', text: `${row.code} is already on ${what}: added once.` })
      onAdd(row.id)
      setNote({ tone: 'ok', text: `${row.code} added. Check its pieces below.` })
    }
    // The full number, or the short one the sticker prints large (MO0001-B001, or B001) when it fits one row here.
    const row = rows.find((r) => r.code.toUpperCase() === code) ?? (() => {
      const fits = rows.filter((r) => r.code.toUpperCase().endsWith(`-${code}`))
      return fits.length === 1 ? fits[0] : undefined
    })()
    if (row) return add(row)
    setBusy(true)
    try {
      const found = await findBundle(code, moId)
      if (!found.bundle) {
        setMatches(found.matches)
        return setNote({ tone: 'info', text: `${code} fits ${found.matches.length} bundles. Pick the one you mean.` })
      }
      const b = found.bundle
      const same = rows.find((r) => r.id === b.id)
      if (same) return add(same)
      const taken = onUnknown ? await onUnknown(b) : null
      if (taken) return setNote(taken)
      setNote({
        tone: 'warn',
        text: moId && b.moId !== moId ? `${b.code} is on ${b.moNumber}, not this order. ${b.where}` : `${b.where} So it cannot be added to ${what}.`,
      })
    } catch (err) {
      setNote({ tone: 'warn', text: err instanceof ApiError ? err.message : 'Could not look that bundle up. Try again.' })
    } finally {
      setBusy(false)
    }
  }
  // The latest rows and ticks, without handing the scanner a new function each time.
  const latest = useRef(handle)
  latest.current = handle
  const onCode = useCallback((c: string) => void latest.current(c), [])

  const Icon = note?.tone === 'ok' ? CheckCircle2 : note?.tone === 'warn' ? MapPin : Info
  return (
    <div className="space-y-1.5">
      {/* The store's scanner, as on Material Requisition (24 Dec 2026, the owner): the phone's camera, a handheld
          scanner or typing; the cursor stays in the box, so one scan follows another. */}
      <Scanner
        onCode={onCode}
        busy={busy}
        focusKey={focusKey}
        placeholder="Scan a bundle sticker, or type its number (MO0001-B001)"
        ariaLabel="Scan a bundle"
        cameraLabel="Scan bundle sticker"
        hint="Point the camera at the bundle's sticker."
        suggestions={
          matches.length ? (
            <ul className="border-border bg-card divide-border divide-y rounded-lg border text-sm" aria-label="Bundles that fit">
              {matches.map((m) => (
                <li key={m.code}>
                  <button type="button" className="hover:bg-secondary flex w-full items-center justify-between gap-3 px-3 py-2 text-left" onClick={() => void latest.current(m.code)}>
                    <span className="font-mono text-xs font-semibold">{m.code}</span>
                    <span className="text-muted-foreground text-xs">
                      {m.style} {m.color}
                      {m.size ? ` · size ${m.size}` : ''} · {m.qty} pcs
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
      {note && (
        <p
          role="status"
          className={`flex items-start gap-1.5 text-xs ${note.tone === 'warn' ? 'warn-text' : note.tone === 'ok' ? 'text-emerald-500' : 'text-muted-foreground'}`}
        >
          <Icon size={13} className="mt-px shrink-0" />
          <span>{note.text}</span>
        </p>
      )}
    </div>
  )
}
