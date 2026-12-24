'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Handshake, Loader2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { AcknowledgeDialog, type AckView } from '@/components/production/floor/AcknowledgeDialog'

/*
 * A transfer card or job-work challan opened from its QR (Step 2 of the after-cutting work, 24 Dec 2026): what
 * went, to whom, when it is due; for an outside unit, its acknowledgement — taken here at handover, or shown once
 * taken.
 */

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null)

export function TransferFacts({ id }: { id: string }) {
  const [v, setV] = useState<AckView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const load = useCallback(() => {
    api
      .get<{ data: AckView }>(`/production/transfers/${id}/acknowledge-view`, { fresh: true })
      .then((r) => setV(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not read the card.'))
  }, [id])
  useEffect(load, [load])

  if (error) return <p className="text-muted-foreground text-sm">{error}</p>
  if (!v) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <Loader2 size={14} className="animate-spin" /> Reading the card…
      </p>
    )
  }
  const sent = v.lines.reduce((s, l) => s + l.sent, 0)
  const counted = v.lines.reduce((s, l) => s + (l.acknowledged ?? 0), 0)
  return (
    <section className="glass-card space-y-3 p-4" aria-label="The card" data-transfer-facts>
      {done && (
        <p className="flex items-start gap-2 text-sm font-medium text-emerald-500" role="status">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> {done}
        </p>
      )}
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <div>
          <p className="text-muted-foreground text-xs">To</p>
          <p>{v.outside ? `${v.vendor} · ${v.toStep}` : v.toStep}</p>
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Sent</p>
          <p>
            {sent} pcs in {v.lines.length} {v.lines.length === 1 ? 'bundle' : 'bundles'} · {day(v.dispatchDate)}
          </p>
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Due date</p>
          <p>{day(v.expectedBackOn) ?? 'None'}</p>
        </div>
        {v.partsSent && (
          <div>
            <p className="text-muted-foreground text-xs">Parts sent</p>
            <p>{v.partsSent}</p>
          </div>
        )}
      </div>
      {v.outside &&
        (v.acknowledged ? (
          <p className={`text-sm ${counted === sent ? 'text-emerald-500' : 'warn-text'}`} data-ack-done>
            <Handshake size={14} className="mr-1.5 inline" />
            Acknowledged {day(v.acknowledged.at)}: the unit counted {counted} of {sent} pcs, signed by {v.acknowledged.signedBy ?? '—'}
            {v.acknowledged.by ? `, entered by ${v.acknowledged.by}` : ''}
            {v.acknowledged.photo ? ' · photo kept' : ''}.
          </p>
        ) : v.status === 'CANCELLED' ? (
          <p className="text-muted-foreground text-sm">Cancelled: nothing to acknowledge.</p>
        ) : can('production', 'create') ? (
          <button type="button" className="btn-primary min-h-[44px]" onClick={() => setOpen(true)}>
            <Handshake size={15} /> Acknowledge handover
          </button>
        ) : (
          <p className="text-muted-foreground text-sm">Not acknowledged yet.</p>
        ))}
      {open && (
        <AcknowledgeDialog
          view={v}
          onClose={() => setOpen(false)}
          onSaved={(m) => {
            setOpen(false)
            setDone(m)
            load()
          }}
        />
      )}
    </section>
  )
}
