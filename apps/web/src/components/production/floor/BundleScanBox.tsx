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
  /** Where it is, in one sentence (R21). */
  where: string
}

/** Looks a scanned bundle up. Refused with the server's words when the code is not a bundle's. */
export async function lookUpBundle(code: string): Promise<ScannedBundle> {
  return (await api.get<{ data: ScannedBundle }>(`/production/bundles/scan?code=${encodeURIComponent(code)}`)).data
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

  const handle = async (raw: string) => {
    const code = raw.trim().toUpperCase()
    if (!code) return
    const add = (row: { id: string; code: string }) => {
      if (scanned.has(row.id)) return setNote({ tone: 'info', text: `${row.code} is already on ${what}: added once.` })
      onAdd(row.id)
      setNote({ tone: 'ok', text: `${row.code} added. Check its pieces below.` })
    }
    const row = rows.find((r) => r.code.toUpperCase() === code)
    if (row) return add(row)
    setBusy(true)
    try {
      const b = await lookUpBundle(code)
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
      <Scanner compact onCode={onCode} busy={busy} autoFocus={false} placeholder="Scan a bundle sticker, or type its number" ariaLabel="Scan a bundle" />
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
