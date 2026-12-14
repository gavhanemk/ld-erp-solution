'use client'

import { useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { ReasonDialog } from '@/components/ui/ReasonDialog'

/**
 * Prints a card for filling in by hand (docs/16 §22): the transfer card's work card, or the
 * alteration card of what came back to be put right. Every print is a new version; printing again
 * asks why, and the one printed before is refused from then on (P8).
 */
export function WorkCardButton({
  transferId,
  transferNumber,
  kind = 'WORK',
  compact = false,
  className,
  onError,
}: {
  transferId: string
  transferNumber: string
  kind?: 'WORK' | 'ALTERATION'
  /** An icon only, for a row of small buttons. */
  compact?: boolean
  className?: string
  /** Where a refusal is said; a plain alert when left out. */
  onError?: (message: string) => void
}) {
  const [asking, setAsking] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const label = kind === 'ALTERATION' ? 'Alteration card' : 'Work card'

  const print = async (reason?: string) => {
    setBusy(true)
    try {
      const res = await api.post<{ data: { version: number } }>(`/production/cards/${transferId}/print`, { kind, reason: reason ?? null })
      setAsking(null)
      window.open(`/print/work-card/${transferId}?kind=${kind}&version=${res.data.version}`, '_blank', 'noopener')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REPRINT_REASON') setAsking(err.message)
      else {
        const m = err instanceof ApiError ? err.message : `Could not print the ${label.toLowerCase()}.`
        if (onError) onError(m)
        else window.alert(m)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={className ?? (compact ? 'btn-ghost p-1' : 'btn-secondary')}
        title={`${label}: ${transferNumber}, for filling in by hand`}
        aria-label={`${label} for ${transferNumber}`}
        disabled={busy}
        onClick={() => void print()}
      >
        <FileSpreadsheet size={compact ? 13 : 15} />
        {!compact && ` ${label}`}
      </button>
      {asking && (
        <ReasonDialog
          title={`Print the ${label.toLowerCase()} again`}
          description={asking}
          confirmLabel="Print again"
          busy={busy}
          onConfirm={(reason) => void print(reason)}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}
