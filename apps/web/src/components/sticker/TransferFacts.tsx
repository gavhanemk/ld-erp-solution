'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Handshake, Loader2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { AcknowledgeDialog, type AckView } from '@/components/production/floor/AcknowledgeDialog'
import { TrimsSettleDialog } from '@/components/production/floor/TrimsSettleDialog'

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
  const [settling, setSettling] = useState(false)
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
      {(v.trims ?? []).length > 0 && (
        <div className="space-y-2" data-card-trims>
          <p className="text-muted-foreground text-xs font-medium uppercase tracking-wide">Trims with {v.outside ? (v.vendor ?? 'the unit') : (v.contractor ?? 'the contractor')}</p>
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-xs">
                  <th className="px-2 py-1.5 font-medium">Item</th>
                  <th className="px-2 py-1.5 text-right font-medium">Issued</th>
                  <th className="px-2 py-1.5 text-right font-medium">Used</th>
                  <th className="px-2 py-1.5 text-right font-medium">Returned</th>
                  <th className="px-2 py-1.5 text-right font-medium">Damaged</th>
                  <th className="px-2 py-1.5 text-right font-medium">Short</th>
                  <th className="px-2 py-1.5 text-right font-medium">With them</th>
                </tr>
              </thead>
              <tbody>
                {(v.trims ?? []).map((x) => (
                  <tr key={x.id} className="border-border border-b last:border-b-0">
                    <td className="px-2 py-1.5">
                      {x.name} <span className="text-muted-foreground text-xs">{x.unit ?? ''}</span>
                    </td>
                    {[x.issued, x.used, x.returned, x.damaged, x.short].map((q, i) => (
                      <td key={i} className="px-2 py-1.5 text-right tabular-nums">
                        {q}
                      </td>
                    ))}
                    <td className={`px-2 py-1.5 text-right font-semibold tabular-nums ${x.withContractor > 0 ? 'warn-text' : 'text-emerald-500'}`}>{x.withContractor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {v.status !== 'CANCELLED' && can('production', 'create') && (v.trims ?? []).some((x) => x.withContractor > 0) && (
            <button type="button" className="btn-secondary min-h-[44px]" onClick={() => setSettling(true)}>
              Settle trims
            </button>
          )}
        </div>
      )}
      {settling && (
        <TrimsSettleDialog
          transferId={v.id}
          card={v.transferNumber}
          contractor={v.outside ? v.vendor : (v.contractor ?? null)}
          trims={v.trims ?? []}
          outside={v.outside}
          onClose={() => setSettling(false)}
          onSaved={(m) => {
            setSettling(false)
            setDone(m)
            load()
          }}
        />
      )}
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
