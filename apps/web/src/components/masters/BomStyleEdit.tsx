'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { styleFormFields } from '@/components/masters/styleFormFields'
import { api, ApiError } from '@/lib/api'

/**
 * The Masters Style form, opened over the BOM window (23 Dec 2026, the owner: a style needed a change while its BOM
 * was being made, and there was no way to without closing the BOM). The whole style is read first — the BOM's own
 * list of styles carries only what its pickers need — and read again once saved, so the BOM gets the colours, sizes
 * and garment type as they now are. The BOM form stays open underneath, everything on it as it was.
 */
export function BomStyleEdit({
  styleId,
  onClose,
  onSaved,
}: {
  styleId: string
  onClose: () => void
  /** The style as saved, read again from the server. */
  onSaved: (style: Record<string, unknown>) => void
}) {
  const [whole, setWhole] = useState<(Record<string, unknown> & { id: string }) | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: Record<string, unknown> & { id: string } }>(`/masters/styles/${styleId}`, { fresh: true })
      .then((r) => {
        if (alive) setWhole(r.data)
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not open the style.')
      })
    return () => {
      alive = false
    }
  }, [styleId])

  if (!whole)
    return (
      <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/30" role="status">
        <div className="bg-card border-border flex items-center gap-2 rounded-lg border px-4 py-3 text-sm shadow-lg">
          {error ? (
            <>
              <span className="text-red-400">{error}</span>
              <button type="button" className="btn-secondary !h-8 !px-3" onClick={onClose}>
                Close
              </button>
            </>
          ) : (
            <>
              <Loader2 size={14} className="animate-spin" /> Opening the style…
            </>
          )}
        </div>
      </div>
    )

  return (
    <MasterFormDialog<{ id: string }>
      open
      stacked
      onClose={onClose}
      onSaved={() => {
        api
          .get<{ data: Record<string, unknown> }>(`/masters/styles/${styleId}`, { fresh: true })
          .then((r) => onSaved(r.data))
          // Saved, but not read back: the BOM keeps the style as it had it, and the form still closes.
          .catch(() => onClose())
      }}
      resource="styles"
      fields={styleFormFields}
      record={whole}
      title="Style"
      columns={4}
      wide
      heading="Edit style"
      submitLabel="Save style"
    />
  )
}
