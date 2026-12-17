'use client'

import { useState } from 'react'
import { AlertTriangle, ArrowUp, CheckCircle2, Circle, ExternalLink, Factory, Lock, Pause, Play, Route } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { oldCutNote } from '../MoFlowStrip'
import { StagesDialog } from '../StagesDialog'
import { isCheck, PROGRESS, type Flow } from './types'

/**
 * An order's production, in the order it happens: its materials issued, its
 * stages loaded from the routing (and changed for this order if need be),
 * then a single pointer to Production Floor — the one place the work itself
 * (cutting, stitching, every stage) is recorded (17 Dec 2026, the owner: this
 * screen had grown its own copy of the job-card board, two screens for the
 * same task; now this screen is status and setup only).
 */

export function MoProductionPanel({
  mo,
  flow,
  materialsIssued,
  requisitionsRaised = false,
  cutWithoutStages = [],
  packed = 0,
  onLoadStages,
  onChanged,
}: {
  mo: { id: string; moNumber: string; status: string; heldAt: string | null; progress: string | null; steps: unknown[] }
  /** The whole order's route and figures, for changing its stages. */
  flow: Flow | null
  materialsIssued: boolean
  /** A requisition is raised for the order, issued or not. */
  requisitionsRaised?: boolean
  /** Cut the old way, before it had stages (cutting numbers): it carries on without stages; no more cutting is recorded that way. */
  cutWithoutStages?: string[]
  /** Pieces packed on the order: once some are, it stays without stages. */
  packed?: number
  onLoadStages: () => void
  onChanged: (message: string) => void
}) {
  const [open, setOpen] = useState<{ kind: 'route' } | { kind: 'hold' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = !['DRAFT', 'CLOSED'].includes(mo.status)
  const staged = mo.steps.length > 0
  /** Stages may still be loaded on it: the server refuses a completed order too. */
  const mayStage = live && mo.status !== 'COMPLETED'
  const oldCut = mayStage && cutWithoutStages.length > 0

  const post = async (path: string, body: unknown, fallback: string) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(path, body)
      setOpen(null)
      onChanged(res.message ?? fallback)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that.')
      setOpen(null)
    } finally {
      setBusy(false)
    }
  }

  const progress = PROGRESS[mo.progress ?? 'NOT_STARTED'] ?? PROGRESS.NOT_STARTED
  const step = (n: number, doneIt: boolean, title: string, body: React.ReactNode) => (
    <li className="flex items-start gap-3">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${doneIt ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}>
        {doneIt ? <CheckCircle2 size={14} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-foreground text-sm font-medium">{title}</p>
        <div className="text-muted-foreground mt-0.5 text-xs">{body}</div>
      </div>
    </li>
  )

  return (
    <>
      <Section
        icon={Factory}
        title="Production"
        actions={
          staged && live ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className={progress.cls}>{progress.label}</span>
              {can('production', 'edit') &&
                (mo.heldAt ? (
                  <button type="button" className="btn-secondary h-7 px-2.5 text-xs" disabled={busy} onClick={() => void post(`/production/orders/${mo.id}/resume`, {}, 'Resumed.')}>
                    <Play size={13} /> Resume
                  </button>
                ) : (
                  <button type="button" className="btn-ghost h-7 px-2.5 text-xs" onClick={() => setOpen({ kind: 'hold' })}>
                    <Pause size={13} /> Hold
                  </button>
                ))}
            </div>
          ) : undefined
        }
      >
        {error && (
          <p className="text-destructive mb-2 flex items-start gap-1.5 text-xs">
            <AlertTriangle size={13} className="mt-px shrink-0" /> {error}
          </p>
        )}
        <ol className="space-y-3">
          {step(
            1,
            materialsIssued,
            'Materials issued',
            materialsIssued
              ? 'The store has issued materials to this order.'
              : mo.status === 'DRAFT'
                ? 'Release the order, then raise its requisitions in Materials from the BOM above.'
                : requisitionsRaised
                  ? 'Requisitions are raised; waiting for the store to issue them (Inventory → Requisitions). Production starts after that.'
                  : 'Raise the requisitions in Materials from the BOM above, and have the store issue them. Production starts after that.',
          )}
          {step(
            2,
            staged,
            'Stages loaded',
            staged ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {(flow?.steps ?? []).map((s, i) => (
                    <span key={s.id} className="flex items-center gap-1">
                      {i > 0 && <span className="text-muted-foreground">→</span>}
                      <span className={`rounded-md border px-1.5 py-0.5 text-[11px] ${s.skippedAt ? 'border-border line-through opacity-60' : isCheck(s) ? 'border-primary/40 text-primary' : 'border-border text-foreground'}`}>
                        {s.name}
                        {s.execution === 'OUTSOURCED' ? ' (outside)' : ''}
                      </span>
                    </span>
                  ))}
                </div>
                {flow?.mo.routing && (
                  <p>
                    From routing {flow.mo.routing.code} v{flow.mo.routing.version}
                    {flow.mo.routing.latest !== flow.mo.routing.version ? ` — the routing is now v${flow.mo.routing.latest}: open Stages to take its new stages` : ''}. To change the stages or their order, change the routing in Masters → Routings.
                  </p>
                )}
                {live && flow && can('production', mo.status === 'DRAFT' ? 'edit' : 'approve') && (
                  <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setOpen({ kind: 'route' })}>
                    <Route size={13} /> Stages
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {oldCut ? (
                  // The server refuses stages for it (CUT_WITHOUT_ROUTE), so no button that looks as if it works.
                  <div className="border-border bg-secondary/40 flex items-start gap-1.5 rounded-lg border border-dashed px-2.5 py-2">
                    <Lock size={13} className="mt-px shrink-0" />
                    <span>{oldCutNote(cutWithoutStages, packed, 'under Cutting below')}</span>
                  </div>
                ) : (
                  <p>The stages come from the style&apos;s routing in Masters → Routings, in its order.</p>
                )}
                {mayStage && can('production', 'edit') && !oldCut &&
                  (materialsIssued ? (
                    <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={onLoadStages}>
                      <Route size={13} /> Set up stages
                    </button>
                  ) : (
                    // Stages are loaded once materials are issued (12 Oct 2026). Said in words,
                    // not only in a tooltip on a button that looks as if it works.
                    <div className="border-border bg-secondary/40 flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-2.5 py-2">
                      <span className="text-muted-foreground inline-flex items-center gap-1.5">
                        <Lock size={13} className="shrink-0" />
                        Set up stages once the store has issued this order&apos;s materials{requisitionsRaised ? '' : ' — raise the requisitions first'}.
                      </span>
                      {!requisitionsRaised && (
                        <button
                          type="button"
                          className="btn-secondary h-7 px-2.5 text-xs"
                          onClick={() => document.getElementById('mo-materials')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                        >
                          <ArrowUp size={13} /> Go to materials
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            ),
          )}
          {step(
            3,
            false,
            'Record the work',
            !staged ? (
              oldCut ? (
                'None for this order while it carries on without stages: its cuttings are listed under Cutting below, and what is packed is booked in Inventory → Finished Goods In.'
              ) : (
                'Once the stages are loaded, cutting, stitching and every stage to the last check is recorded on Production Floor.'
              )
            ) : (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span>Cutting, stitching and every stage of this order — the same sheets, not a separate system.</span>
                <a href={`/production/floor?tab=cards&q=${encodeURIComponent(mo.moNumber)}`} className="btn-secondary h-7 shrink-0 px-2.5 text-xs">
                  <ExternalLink size={13} /> Open on Production Floor
                </a>
              </div>
            ),
          )}
        </ol>
        {mo.heldAt && (
          <p className="warn-text mt-2 flex items-center gap-1.5 text-xs">
            <Circle size={10} /> On hold since {formatDate(mo.heldAt)}: nothing can be recorded on its sheets until it is resumed.
          </p>
        )}
      </Section>

      {open?.kind === 'route' && flow && (
        <StagesDialog
          moId={flow.mo.id}
          moNumber={flow.mo.moNumber}
          styleIds={[]}
          flow={flow}
          onClose={() => setOpen(null)}
          onSaved={(m) => {
            setOpen(null)
            onChanged(m)
          }}
        />
      )}
      {open?.kind === 'hold' && (
        <ReasonDialog
          title={`Hold ${mo.moNumber}?`}
          description="Nothing can be recorded on its sheets until it is resumed. Its pieces stay where they are."
          confirmLabel="Hold it"
          placeholder="Buyer query on the collar"
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void post(`/production/orders/${mo.id}/hold`, { reason }, 'On hold.')}
        />
      )}
    </>
  )
}
