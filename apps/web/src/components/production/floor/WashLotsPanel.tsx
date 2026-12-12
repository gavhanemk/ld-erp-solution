'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Ban, CheckCircle2, Droplets, Plus, Printer, Undo2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { stickerPage } from '@/lib/stickerLink'
import { Section } from '@/components/purchase/Section'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { StartWashLotDialog } from './StartWashLotDialog'
import { CloseWashLotDialog } from './CloseWashLotDialog'
import { bundleShort, pcs, type Flow, type FlowStep, type FlowWashLot } from './types'

const STATUS: Record<FlowWashLot['status'], [string, string]> = {
  OPEN: ['In the wash', 'badge-info'],
  WASHED: ['Washed, to count out', 'badge-warning'],
  CLOSED: ['Counted out', 'badge-success'],
  CANCELLED: ['Cancelled', 'badge-neutral'],
}

type Open = { kind: 'start' } | { kind: 'close'; lot: FlowWashLot } | { kind: 'undo'; lot: FlowWashLot } | { kind: 'cancel'; lot: FlowWashLot }
const openWindow = (url: string) => window.open(url, '_blank', 'noopener')

/**
 * A washing stage's wash lots (docs/16 R25, R26): the bundles washed
 * together, each keeping its own sticker. Start one with the bundles in hand,
 * mark it washed, count it out bundle by bundle (or by size, into new
 * bundles, when the washer mixed them), print its tag; a close can be undone
 * while its pieces are still where it put them.
 */
export function WashLotsPanel({ d, step, onChanged }: { d: Flow; step: FlowStep; onChanged: (message: string) => void }) {
  const lots = (d.washLots ?? []).filter((l) => l.stepId === step.id)
  const live = !['DRAFT', 'CLOSED'].includes(d.mo.status) && !d.mo.held
  const mayCreate = can('production', 'create') && live
  const mayEdit = can('production', 'edit') && live
  const [open, setOpen] = useState<Open | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!step.worksInLots && !lots.length) return null

  const post = async (url: string, body: object, fallback: string) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(url, body)
      setOpen(null)
      onChanged(res.message ?? fallback)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that.')
    } finally {
      setBusy(false)
    }
  }
  const done = (message: string) => {
    setOpen(null)
    onChanged(message)
  }

  return (
    <Section
      icon={Droplets}
      title="Wash lots"
      actions={
        mayCreate && step.worksInLots ? (
          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setOpen({ kind: 'start' })}>
            <Plus size={13} /> Start wash lot
          </button>
        ) : undefined
      }
    >
      {error && <p className="text-destructive mb-2 text-sm">{error}</p>}
      {!lots.length ? (
        <p className="text-muted-foreground text-sm">No wash lot yet. Start one with the bundles in hand here: each keeps its own sticker through the wash.</p>
      ) : (
        <ul className="space-y-2" data-wash-lots>
          {lots.map((l) => {
            const [word, badge] = STATUS[l.status]
            const openLot = l.status === 'OPEN' || l.status === 'WASHED'
            return (
              <li key={l.id} className="border-border bg-card rounded-lg border p-2.5 text-sm" data-wash-lot={l.code}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <Link href={stickerPage(l.code)} className="text-primary font-mono font-semibold hover:underline">
                        {l.code}
                      </Link>
                      <span className={badge}>{word}</span>
                      <span className="text-muted-foreground text-xs">
                        {l.bundles.length} {l.bundles.length === 1 ? 'bundle' : 'bundles'} · {pcs(l.pieces)} in
                        {l.recipe ? ` · ${l.recipe}` : ''}
                        {l.vendor ? ` · at ${l.vendor.name}` : ''} · {formatDate(l.startedAt)}
                      </span>
                    </p>
                    <p className="text-muted-foreground mt-1 font-mono text-[11px]">{l.bundles.map((b) => `${bundleShort(b.code)} ${b.in}`).join(' · ')}</p>
                    {l.made.length > 0 && (
                      <p className="text-primary mt-1 text-xs">
                        The washer mixed them{l.regroupReason ? ` (${l.regroupReason})` : ''}: re-bundled as {l.made.map((b) => `${bundleShort(b.code)} ${b.qty}`).join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {mayCreate && l.status === 'OPEN' && (
                      <button type="button" className="btn-ghost h-7 px-2 text-xs" disabled={busy} onClick={() => void post(`/production/wash-lots/${l.id}/washed`, {}, 'Washed.')}>
                        <CheckCircle2 size={13} /> Washed
                      </button>
                    )}
                    {mayCreate && openLot && (
                      <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => setOpen({ kind: 'close', lot: l })}>
                        <Droplets size={13} /> Count out
                      </button>
                    )}
                    {l.status !== 'CANCELLED' && (
                      <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => openWindow(`/print/wash-lots?ids=${l.id}`)} title="Print the lot's tag">
                        <Printer size={13} /> Tag
                      </button>
                    )}
                    {l.made.some((b) => b.id) && (
                      <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => openWindow(`/print/bundles?mo=${d.mo.id}&ids=${l.made.map((b) => b.id).filter(Boolean).join(',')}`)}>
                        <Printer size={13} /> New stickers
                      </button>
                    )}
                    {mayEdit && l.status === 'CLOSED' && (
                      <button type="button" className="btn-ghost text-muted-foreground h-7 px-2 text-xs" onClick={() => setOpen({ kind: 'undo', lot: l })}>
                        <Undo2 size={13} /> Undo count-out
                      </button>
                    )}
                    {mayEdit && openLot && (
                      <button type="button" className="btn-ghost text-muted-foreground h-7 px-2 text-xs" onClick={() => setOpen({ kind: 'cancel', lot: l })}>
                        <Ban size={13} /> Cancel
                      </button>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {open?.kind === 'start' && (
        <StartWashLotDialog
          flow={d}
          step={step}
          onClose={() => setOpen(null)}
          onSaved={(m, lotId) => {
            done(m)
            openWindow(`/print/wash-lots?ids=${lotId}`)
          }}
        />
      )}
      {open?.kind === 'close' && (
        <CloseWashLotDialog
          flow={d}
          step={step}
          lot={open.lot}
          onClose={() => setOpen(null)}
          onSaved={(m, madeIds) => {
            done(m)
            if (madeIds.length) openWindow(`/print/bundles?mo=${d.mo.id}&ids=${madeIds.join(',')}`)
          }}
        />
      )}
      {open?.kind === 'undo' && (
        <ReasonDialog
          title={`Undo the count-out of ${open.lot.code}?`}
          description={`The pieces go back into the wash as they were${open.lot.made.length ? ', in the bundles that went in; the new bundles stay on file, empty' : ''}. Refused if they have moved on since.`}
          confirmLabel="Undo it"
          danger
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void post(`/production/wash-lots/${open.lot.id}/undo-close`, { reason }, 'Undone.')}
        />
      )}
      {open?.kind === 'cancel' && (
        <ReasonDialog
          title={`Cancel ${open.lot.code}?`}
          description="Nothing on the floor changes: its bundles are free to go into another lot."
          confirmLabel="Cancel the lot"
          danger
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void post(`/production/wash-lots/${open.lot.id}/cancel`, { reason }, 'Cancelled.')}
        />
      )}
    </Section>
  )
}
