'use client'

import { Fragment, useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ArrowUp, BarChart3, CheckCircle2, ChevronRight, Circle, ExternalLink, Eye, Factory, Lock, Palette, Pause, PencilLine, Play, Route } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn, formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { FormFrame } from '@/components/ui/FormFrame'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { oldCutNote } from '../MoFlowStrip'
import { StagesDialog } from '../StagesDialog'
import { SheetView } from './SheetView'
import { ColourSizeView } from './ColourSizeView'
import { MaterialCell, materialRoom, StageMaterialDialog, useMaterial } from './StageMaterial'
import { holderOf, isCheck, type Flow, type FlowStep, type MaterialReady, type StageMaterial, type StepFigures } from './types'

/**
 * An order's production, in two screens (19 Dec 2026, the owner):
 *
 *   Routing Stages       — the stages its pieces go through, from its style's
 *                          routing: set up once the materials are issued, and
 *                          each stage's settings looked after.
 *   Production Progress  — where the pieces are, stage by stage: received, in
 *                          hand, passed on, damaged; and Record on each stage.
 *
 * Record opens that stage's sheet for this order — the very sheet Production
 * Floor opens, with its own rules, not a copy (19 Dec 2026, the owner: "we are
 * doing all process in one page… can we do production entries from here
 * also"). An order of several colours has a work card a colour, so the colour
 * is picked first.
 */

type Tab = 'stages' | 'progress'

/** One of the order's work cards (a colour), with its own figures at each stage. */
interface Card {
  id: string
  jobCardNumber: string
  moLine: { color: string; totalQty: number; style: { code: string } }
  steps: Array<{ id: string; figures: StepFigures | null }>
}

const STATE: Record<string, { label: string; cls: string }> = {
  NOT_STARTED: { label: 'Not started', cls: 'badge-neutral' },
  // Sent there, none received yet.
  ON_THE_WAY: { label: 'On the way', cls: 'badge-purple' },
  IN_PROGRESS: { label: 'In progress', cls: 'badge-info' },
  DONE: { label: 'Done', cls: 'badge-success' },
  SKIPPED: { label: 'Skipped', cls: 'badge-neutral' },
}
/** Pieces in hand, none of the stage's material issued (28 Dec 2026). */
const WAITING_MATERIAL = { label: 'Waiting for material', cls: 'badge-warning' }
const n = (v: number) => v.toLocaleString('en-IN')
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0)

export function MoProductionPanel({
  mo,
  flow,
  materialsIssued,
  requisitionsRaised = false,
  cutWithoutStages = [],
  packed = 0,
  due = null,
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
  /** Its planned end date: how long is left, or how late it is. */
  due?: string | null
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
  // Opens on where the work is: the stages until it has started, then its progress.
  const [tab, setTab] = useState<Tab>(() => (staged && mo.progress && mo.progress !== 'NOT_STARTED' ? 'progress' : 'stages'))

  // Record: the order's work cards, the stage whose colour is being picked, and the sheet open.
  const [cards, setCards] = useState<Card[] | null>(null)
  const [cardsError, setCardsError] = useState<string | null>(null)
  const [picking, setPicking] = useState<FlowStep | null>(null)
  const [sheet, setSheet] = useState<{ jobCardId: string; stepId: string } | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  // Production Progress two ways: the whole order stage by stage, or colour × size at one stage.
  const [view, setView] = useState<'whole' | 'matrix'>('whole')
  // Bumped when a sheet closes, so the colour × size grid reads its figures again.
  const [version, setVersion] = useState(0)
  // Each stage's material (26 Dec 2026): read with the progress, again whenever a sheet closes.
  const material = useMaterial(staged && tab === 'progress' ? mo.id : null, version)
  const [materialOf, setMaterialOf] = useState<StageMaterial | null>(null)
  const loadCards = useCallback(async () => {
    try {
      const res = await api.get<{ data: Card[] }>(`/production/job-cards?moId=${mo.id}&show=all&limit=200`)
      setCards(res.data)
      setCardsError(null)
    } catch (err) {
      setCardsError(err instanceof ApiError ? err.message : 'Could not load the work cards.')
    }
  }, [mo.id])
  useEffect(() => {
    if (tab === 'progress' && staged) void loadCards()
  }, [tab, staged, loadCards])

  /** Record at a stage: its sheet straight away for a one-colour order, the colour picked first otherwise. */
  const record = (s: FlowStep) => {
    if (cards?.length === 1) setSheet({ jobCardId: cards[0].id, stepId: s.id })
    else setPicking(s)
  }
  /** The sheet closed: the order's figures read again once, if anything was saved on it. */
  const closeSheet = () => {
    setSheet(null)
    void loadCards()
    setVersion((v) => v + 1)
    if (saved) onChanged(saved)
    setSaved(null)
  }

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

  // Due: days left, today, or days late — counted in whole days from today.
  const dueNote = (() => {
    if (mo.status === 'COMPLETED') return null
    if (!due) return { text: 'No due date', cls: 'badge-neutral' }
    const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
    const left = Math.round((day(new Date(due)) - day(new Date())) / 86_400_000)
    const when = formatDate(due)
    if (left < 0) return { text: `Due ${when} · ${-left} ${left === -1 ? 'day' : 'days'} late`, cls: 'badge-danger' }
    if (left === 0) return { text: `Due today, ${when}`, cls: 'badge-warning' }
    return { text: `Due ${when} · ${left} ${left === 1 ? 'day' : 'days'} left`, cls: left <= 3 ? 'badge-warning' : 'badge-neutral' }
  })()
  const routing = flow?.mo.routing ?? null
  const steps = flow?.steps ?? []
  const mayChangeStages = live && !!flow && can('production', mo.status === 'DRAFT' ? 'edit' : 'approve')
  // The sheets themselves decide what may be entered; the button says Open where nothing can be.
  const mayRecord = live && !mo.heldAt && (can('production', 'create') || can('production', 'edit'))

  /** One prerequisite, ticked once done: what has to happen before the stages can be loaded. */
  const need = (doneIt: boolean, title: string, body: React.ReactNode) => (
    <li className="flex items-start gap-3">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${doneIt ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}>
        {doneIt ? <CheckCircle2 size={14} /> : <Circle size={10} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-foreground text-sm font-medium">{title}</p>
        <div className="text-muted-foreground mt-0.5 text-xs">{body}</div>
      </div>
    </li>
  )

  const tabs: Array<{ key: Tab; label: string; icon: React.ElementType }> = [
    { key: 'stages', label: 'Routing Stages', icon: Route },
    { key: 'progress', label: 'Production Progress', icon: BarChart3 },
  ]

  return (
    <>
      <Section
        icon={Factory}
        title="Production"
        actions={
          staged && live ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* When it is due, and how that stands (owner's review, 22 Dec 2026); the order's status is the window's. */}
              {dueNote && <span className={dueNote.cls}>{dueNote.text}</span>}
              {can('production', 'edit') &&
                (mo.heldAt ? (
                  <button type="button" className="btn-secondary h-8 px-3 text-xs" disabled={busy} onClick={() => void post(`/production/orders/${mo.id}/resume`, {}, 'Resumed.')}>
                    <Play size={13} /> Resume
                  </button>
                ) : (
                  <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setOpen({ kind: 'hold' })}>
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

        {/* The two screens. */}
        <div className="border-border mb-4 flex gap-1 border-b" role="tablist" aria-label="Stages and production">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                '-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-2 py-2 text-[13px] font-medium transition-colors sm:px-3 sm:text-sm',
                tab === t.key ? 'border-primary text-primary' : 'text-muted-foreground hover:text-foreground border-transparent',
              )}
            >
              <t.icon size={15} /> {t.label}
            </button>
          ))}
        </div>

        {tab === 'stages' ? (
          staged ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs">
                  {routing ? (
                    <>
                      From routing <span className="text-foreground font-semibold">{routing.code}</span> — {routing.name} · version {routing.version}
                    </>
                  ) : (
                    'The stages of this order.'
                  )}
                  {' · '}
                  {steps.length} {steps.length === 1 ? 'stage' : 'stages'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {routing?.id && (
                    <a
                      href={`/masters/routings?open=${routing.id}&for=${encodeURIComponent(mo.moNumber)}`}
                      target="_blank"
                      rel="noopener"
                      className="text-primary inline-flex items-center gap-1 text-xs font-semibold hover:underline"
                    >
                      Open in Masters <ExternalLink size={12} />
                    </a>
                  )}
                  {mayChangeStages && (
                    <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setOpen({ kind: 'route' })}>
                      <Route size={13} /> Stage settings
                    </button>
                  )}
                </div>
              </div>
              {routing && routing.latest !== routing.version && (
                <p className="warn-text flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                  <AlertTriangle size={13} className="mt-px shrink-0" />
                  {routing.code} is now version {routing.latest}. Open Stage settings to take its new stages ahead of the pieces.
                </p>
              )}
              <div className="border-border bg-secondary/30 rounded-lg border px-3 py-3">
                <StageFlow steps={steps} />
              </div>
              <p className="text-muted-foreground text-xs">To change the stages or their order, change the routing in Masters → Routings; each stage&apos;s own settings for this order are in Stage settings.</p>
            </div>
          ) : (
            // Not loaded yet: what has to happen first, and Set up stages once it can.
            <ol className="space-y-3">
              {need(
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
              {need(
                false,
                'Stages loaded',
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
                  {mayStage &&
                    can('production', 'edit') &&
                    !oldCut &&
                    (materialsIssued ? (
                      <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={onLoadStages}>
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
                </div>,
              )}
            </ol>
          )
        ) : !staged ? (
          <p className="border-border bg-secondary/40 text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-sm">
            {oldCut
              ? 'None for this order while it carries on without stages: its cuttings are listed under Cutting below, and what is packed is booked in Inventory → Finished Goods In.'
              : 'Production progress shows here, stage by stage, once the stages are loaded (Routing Stages).'}
          </p>
        ) : (
          <div className="space-y-3">
            {cardsError && (
              <p className="text-destructive flex items-start gap-1.5 text-xs">
                <AlertTriangle size={13} className="mt-px shrink-0" /> {cardsError}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="group" aria-label="View">
                {(
                  [
                    ['whole', 'Whole order'],
                    ['matrix', 'Colour × size'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                    className={cn('whitespace-nowrap rounded-md px-3 py-1.5 text-sm', view === key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {view === 'matrix' ? (
              <ColourSizeView moId={mo.id} steps={steps} version={version} mayRecord={mayRecord} onOpen={(jobCardId, stepId) => setSheet({ jobCardId, stepId })} />
            ) : (
              <>
                <StageProgress steps={steps} onRecord={cards?.length ? record : undefined} mayRecord={mayRecord} material={material} onMaterial={setMaterialOf} />
                {flow?.balance && flow.balance.cut + flow.balance.opening > 0 && <BalanceLine b={flow.balance} />}
              </>
            )}
          </div>
        )}

        {mo.heldAt && (
          <p className="warn-text mt-3 flex items-center gap-1.5 text-xs">
            <Circle size={10} /> On hold since {formatDate(mo.heldAt)}: nothing can be recorded on its sheets until it is resumed.
          </p>
        )}
      </Section>

      {materialOf && <StageMaterialDialog st={materialOf} onClose={() => setMaterialOf(null)} />}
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
      {picking && cards && (
        <PickCard
          step={picking}
          moNumber={mo.moNumber}
          cards={cards}
          mayRecord={mayRecord}
          noMaterial={(() => {
            const st = material?.stages.find((m) => m.stepId === picking.id)
            return materialRoom(st) === 0 && !st?.pending.length
          })()}
          onPick={(c) => {
            setPicking(null)
            setSheet({ jobCardId: c.id, stepId: picking.id })
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {sheet && <SheetView jobCardId={sheet.jobCardId} stepId={sheet.stepId} onClose={closeSheet} onChanged={(m) => m && setSaved(m)} />}
    </>
  )
}

/**
 * Whether a stage has work to record for the order, or for one colour of it:
 * at cutting, until all is cut and sent on; at any other stage, once pieces
 * are there or on their way. A stage nothing has reached yet has nothing to
 * record (21 Dec 2026, the owner: "I didn't even issue anything to those
 * process so how can I record") — its sheet can only be viewed.
 */
function workAt(s: FlowStep, f: StepFigures | null | undefined) {
  if (s.skippedAt) return false
  if (!f) return s.kind === 'CUTTING'
  if (s.kind === 'CUTTING') return f.state !== 'DONE'
  return f.inTransit + f.inHand + f.waiting + f.atVendor + f.inRework + f.damagedNow + f.rejectedNow + f.short > 0
}

/**
 * Record (or View) on an order of several colours: which colour's work card,
 * in a table like the order's other windows — each colour with its figures at
 * this stage and its state, and Record where it has work, View where nothing
 * has reached it yet.
 */
function PickCard({
  step,
  moNumber,
  cards,
  mayRecord,
  noMaterial = false,
  onPick,
  onClose,
}: {
  step: FlowStep
  moNumber: string
  cards: Card[]
  mayRecord: boolean
  /** None of the stage's material is issued: a colour with pieces in hand waits for it (28 Dec 2026). */
  noMaterial?: boolean
  onPick: (c: Card) => void
  onClose: () => void
}) {
  const cutting = step.kind === 'CUTTING'
  const cols = cutting ? ['Cut', 'Cut, to send', 'Sent on'] : ['Received', 'In hand', step.last ? 'Packed' : 'Passed on']
  // In work card order, JC1 first (the list comes newest first).
  const rows = [...cards]
    .sort((a, b) => a.jobCardNumber.localeCompare(b.jobCardNumber, undefined, { numeric: true }))
    .map((c) => {
      const f = c.steps.find((s) => s.id === step.id)?.figures ?? null
      const figs = cutting
        ? [f?.completed ?? 0, f?.waiting ?? 0, f?.sentOn ?? 0]
        : [f?.received ?? 0, (f?.inHand ?? 0) + (f?.waiting ?? 0) + (f?.atVendor ?? 0) + (f?.inRework ?? 0), step.last ? (f?.packed ?? 0) : (f?.sentOn ?? 0)]
      const waits = noMaterial && (f?.inHand ?? 0) > 0
      return { c, f, figs, coming: f?.inTransit ?? 0, work: mayRecord && workAt(step, f) && !waits, state: waits ? WAITING_MATERIAL : (STATE[f?.state ?? 'NOT_STARTED'] ?? STATE.NOT_STARTED) }
    })
  const total = sum(cards.map((c) => c.moLine.totalQty))
  const action = (r: (typeof rows)[number], wide = false) => (
    <button
      type="button"
      onClick={() => onPick(r.c)}
      className={cn(r.work ? 'btn-primary' : 'btn-secondary', 'h-8 whitespace-nowrap px-3 text-xs', wide && 'w-full justify-center')}
    >
      {r.work ? <PencilLine size={13} /> : <Eye size={13} />} {r.work ? 'Record' : 'View'}
    </button>
  )
  return (
    <FormFrame
      icon={Palette}
      title={`${step.name} — choose a colour`}
      subtitle={`${moNumber} · ${cards.length} colours · ${n(total)} pcs · each colour has its own work card`}
      width="max-w-4xl"
      primary={null}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      footerNote={`Record opens the colour's ${step.name.toLowerCase()} sheet where it has work; View opens it when nothing has reached ${step.name} yet.`}
      onClose={onClose}
    >
      <Section icon={Palette} title={`${step.name} by colour`}>
        {/* A desk: a row a colour. */}
        <div className="border-border hidden overflow-x-auto rounded-lg border md:block">
          <table className="w-full text-sm">
            <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5 text-left font-semibold">Colour</th>
                <th className="whitespace-nowrap px-3 py-2.5 text-left font-semibold">Work card</th>
                <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Order qty</th>
                {cols.map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">
                    {h}
                  </th>
                ))}
                <th className="whitespace-nowrap px-3 py-2.5 text-left font-semibold">Status</th>
                <th className="px-3 py-2.5" aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.c.id} className="border-border hover:bg-secondary/50 cursor-pointer border-t" onClick={() => onPick(r.c)}>
                  <td className="px-3 py-2.5">
                    <span className="text-foreground font-semibold">{r.c.moLine.color}</span>
                    <div className="text-muted-foreground whitespace-nowrap text-xs">{r.coming > 0 ? `${n(r.coming)} on the way here` : r.c.moLine.style.code}</div>
                  </td>
                  <td className="text-muted-foreground px-3 py-2.5 font-mono text-xs">{r.c.jobCardNumber.split('-').pop()}</td>
                  <td className="text-foreground px-3 py-2.5 text-right tabular-nums">{n(r.c.moLine.totalQty)}</td>
                  {r.figs.map((v, i) => (
                    <td key={cols[i]} className={cn('px-3 py-2.5 text-right tabular-nums', v ? 'text-foreground font-medium' : 'text-muted-foreground')}>
                      {v ? n(v) : '—'}
                    </td>
                  ))}
                  <td className="px-3 py-2.5">
                    <span className={cn(r.state.cls, 'whitespace-nowrap')}>{r.state.label}</span>
                  </td>
                  <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                    {action(r)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* A phone: a card a colour. */}
        <ul className="space-y-2 md:hidden">
          {rows.map((r) => (
            <li key={r.c.id} className="border-border bg-card rounded-lg border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-foreground font-semibold">{r.c.moLine.color}</span>{' '}
                  <span className="text-muted-foreground font-mono text-xs">{r.c.jobCardNumber.split('-').pop()}</span>
                  <div className="text-muted-foreground text-xs">
                    {n(r.c.moLine.totalQty)} pcs{r.coming > 0 ? ` · ${n(r.coming)} on the way here` : ''}
                  </div>
                </div>
                <span className={cn(r.state.cls, 'shrink-0')}>{r.state.label}</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                {r.figs.map((v, i) => (
                  <div key={cols[i]} className="bg-secondary/50 rounded-md px-1 py-1.5">
                    <div className="text-foreground text-sm font-semibold tabular-nums">{v ? n(v) : '—'}</div>
                    <div className="text-muted-foreground text-xs">{cols[i]}</div>
                  </div>
                ))}
              </div>
              <div className="mt-2">{action(r, true)}</div>
            </li>
          ))}
        </ul>
      </Section>
    </FormFrame>
  )
}

/**
 * The order's stages, numbered, left to right with an arrow between each —
 * the same picture the routing page draws: its department under its name, and
 * a check, an outside unit, a stage that may be skipped or one left out each
 * marked. Scrolls sideways on a phone rather than squeezing.
 */
function StageFlow({ steps }: { steps: FlowStep[] }) {
  return (
    <ol className="flex items-start overflow-x-auto pb-1" aria-label="The order's stages">
      {steps.map((s, i) => {
        const check = isCheck(s)
        const notes = [
          s.skippedAt ? 'Left out' : null,
          check ? 'Check' : null,
          s.execution === 'OUTSOURCED' ? 'Outside unit' : null,
          !s.skippedAt && s.skip !== 'NEVER' ? 'Can be skipped' : null,
        ].filter(Boolean)
        return (
          <Fragment key={s.id}>
            <li className={cn('flex w-28 shrink-0 flex-col items-center text-center', s.skippedAt && 'opacity-60')}>
              <span
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold tabular-nums text-white shadow-sm',
                  s.skippedAt ? 'bg-muted-foreground' : check ? 'bg-emerald-600 ring-4 ring-emerald-500/15' : 'bg-primary ring-primary/15 ring-4',
                )}
              >
                {i + 1}
              </span>
              <span className={cn('text-foreground mt-2 text-sm font-medium leading-tight', s.skippedAt && 'line-through')}>{s.name}</span>
              <span className="text-muted-foreground mt-0.5 text-xs leading-tight">{s.department.name}</span>
              {notes.length > 0 && <span className="text-primary mt-0.5 text-xs leading-tight">{notes.join(' · ')}</span>}
            </li>
            {i < steps.length - 1 && (
              <li aria-hidden className="relative mt-4 h-px min-w-[20px] flex-1 bg-border">
                <ChevronRight size={14} className="text-muted-foreground absolute -right-1 -top-[7px]" />
              </li>
            )}
          </Fragment>
        )
      })}
    </ol>
  )
}

/**
 * Where the pieces are, stage by stage — read off the order's own figures,
 * nothing entered here: pieces received, in hand (being worked, done and
 * waiting to send on, at an outside unit or in rework), passed on to the next
 * stage (packed, at the last), and damaged — as the stage's own sheet counts
 * them: damaged and failed there; at cutting, its waste pieces. A table on a
 * desk, a card a stage on a phone. A stage with work has Record, which opens
 * its sheet; one nothing has reached yet has View, and says which stage its
 * pieces wait on.
 */
/**
 * The order's balance (G16), in one sentence (28 Dec 2026, the owner): every piece cut, or put on the floor at opening,
 * accounted for — or how many are missing, or more than were cut.
 */
function BalanceLine({ b }: { b: NonNullable<Flow['balance']> }) {
  const came = b.cut + (b.opening ?? 0)
  const what = b.opening ? 'cut and opening pieces' : 'cut pieces'
  const found = came - b.difference
  const q = (v: number) => v.toLocaleString('en-IN')
  return (
    <p className={cn('mt-2 text-sm', b.difference ? 'text-destructive font-medium' : 'text-muted-foreground')} data-mo-balance>
      {!b.difference
        ? `All ${q(came)} ${what} are accounted for.`
        : b.difference > 0
          ? `${q(came)} ${b.opening ? 'cut and opening' : 'cut'}, ${q(found)} found at the stages: ${q(b.difference)} pcs missing. Tell the production manager.`
          : `${q(came)} ${b.opening ? 'cut and opening' : 'cut'}, ${q(found)} found at the stages: ${q(-b.difference)} pcs more than were cut. Tell the production manager.`}
    </p>
  )
}

/** An outside stage's state, from its job work: not sent, with the job worker, or all back. */
function outsideState(o: NonNullable<StepFigures['outside']> | null) {
  if (!o || o.sent === 0) return { label: 'Not sent', cls: 'badge-neutral' }
  if (o.pending > 0) return { label: 'With the job worker', cls: 'badge-info' }
  return { label: 'Back', cls: 'badge-success' }
}

/** An outside stage's figures from its job work (Part 6), in one line: sent, back, accepted, rejected, pending. */
function OutsideFigures({ o }: { o: NonNullable<StepFigures['outside']> }) {
  const parts: Array<[string, number, string?]> = [
    ['Sent', o.sent],
    ['Back', o.back],
    ['Accepted', o.accepted],
    ...(o.rejected + o.damaged > 0 ? ([['Rejected', o.rejected + o.damaged, 'text-red-500']] as Array<[string, number, string]>) : []),
    ['Pending', o.pending, o.pending > 0 ? 'warn-text font-semibold' : undefined],
  ]
  return (
    <span className="inline-flex flex-wrap justify-end gap-x-3 gap-y-0.5 text-xs">
      {parts.map(([label, v, cls]) => (
        <span key={label} className="whitespace-nowrap">
          <span className="text-muted-foreground">{label}</span> <span className={cn('tabular-nums text-foreground', cls)}>{n(v)}</span>
        </span>
      ))}
    </span>
  )
}

function StageProgress({
  steps,
  onRecord,
  mayRecord,
  material,
  onMaterial,
}: {
  steps: FlowStep[]
  onRecord?: (s: FlowStep) => void
  mayRecord: boolean
  material?: MaterialReady | null
  onMaterial?: (st: StageMaterial) => void
}) {
  const materialOf = (s: FlowStep) => material?.stages.find((m) => m.stepId === s.id)
  // Pieces in hand with none of the stage's material issued: nothing can be recorded there yet (28 Dec 2026, the owner).
  const waitsForMaterial = (s: FlowStep) => !s.skippedAt && (s.figures?.inHand ?? 0) > 0 && materialRoom(materialOf(s)) === 0 && !materialOf(s)?.pending.length
  const recordButton = (s: FlowStep, wide = false) => {
    if (!onRecord || s.skippedAt) return null
    const work = mayRecord && workAt(s, s.figures) && !waitsForMaterial(s)
    return (
      <button
        type="button"
        className={cn(work ? 'btn-secondary' : 'btn-ghost text-muted-foreground', 'h-8 px-3 text-xs', wide && 'w-full justify-center')}
        onClick={() => onRecord(s)}
        title={work ? `Record the work at ${s.name} for this order` : `View the ${s.name.toLowerCase()} sheet: nothing to record there yet`}
      >
        {work ? <PencilLine size={13} /> : <Eye size={13} />} {work ? 'Record' : 'View'}
      </button>
    )
  }
  const rows = steps.map((s, i) => {
    const f = s.figures
    const state = s.skippedAt ? 'SKIPPED' : (f?.state ?? 'NOT_STARTED')
    return {
      s,
      i,
      received: f?.received ?? 0,
      inHand: (f?.inHand ?? 0) + (f?.waiting ?? 0) + (f?.atVendor ?? 0) + (f?.inRework ?? 0),
      passed: s.last ? (f?.packed ?? 0) : (f?.sentOn ?? 0),
      // Damaged pieces later written off are counted once, as damaged (scrapped is what was decided about them).
      waste: (f?.damaged ?? 0) + (f?.rejected ?? 0) + (s.kind === 'CUTTING' ? (f?.scrapped ?? 0) : 0),
      coming: f?.inTransit ?? 0,
      // An outside stage (job work Part 6): its job work, never our done.
      out: s.execution === 'OUTSOURCED' ? (f?.outside ?? null) : null,
      state: s.execution === 'OUTSOURCED' && !s.skippedAt ? outsideState(f?.outside ?? null) : waitsForMaterial(s) ? WAITING_MATERIAL : (STATE[state] ?? STATE.NOT_STARTED),
    }
  })
  return (
    <>
      <div className="border-border hidden overflow-x-auto rounded-lg border md:block">
        <table className="w-full text-sm">
          <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
            <tr>
              <th className="w-10 px-3 py-2.5 text-left font-semibold">#</th>
              <th className="px-3 py-2.5 text-left font-semibold">Stage</th>
              <th className="px-3 py-2.5 text-left font-semibold">Done by</th>
              <th className="px-3 py-2.5 text-right font-semibold">Received</th>
              <th className="px-3 py-2.5 text-right font-semibold">In hand</th>
              <th className="px-3 py-2.5 text-right font-semibold">Passed on</th>
              <th className="px-3 py-2.5 text-right font-semibold">Damaged</th>
              {material && <th className="px-3 py-2.5 text-left font-semibold">Material</th>}
              <th className="px-3 py-2.5 text-left font-semibold">Status</th>
              {onRecord && <th className="px-3 py-2.5" aria-label="Record" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.s.id} className={cn('border-border border-t', r.s.skippedAt && 'opacity-60')}>
                <td className="text-muted-foreground px-3 py-2.5 tabular-nums">{r.i + 1}</td>
                <td className="px-3 py-2.5">
                  <span className="text-foreground font-semibold">{r.s.name}</span>
                  {r.coming > 0 && <div className="text-muted-foreground text-xs">{n(r.coming)} on the way to it</div>}
                </td>
                <td className="text-muted-foreground px-3 py-2.5">{holderOf(r.s)}</td>
                {r.out ? (
                  <td colSpan={4} className="px-3 py-2.5 text-right" data-outside-figures={r.s.name}>
                    <OutsideFigures o={r.out} />
                  </td>
                ) : (
                  <>
                    <td className="text-foreground px-3 py-2.5 text-right tabular-nums">{n(r.received)}</td>
                    <td className="text-foreground px-3 py-2.5 text-right tabular-nums">{n(r.inHand)}</td>
                    <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                      {n(r.passed)}
                      {r.s.last && r.passed > 0 && <span className="text-muted-foreground text-xs"> packed</span>}
                    </td>
                    <td className={cn('px-3 py-2.5 text-right tabular-nums', r.waste > 0 ? 'text-red-500' : 'text-foreground')}>{n(r.waste)}</td>
                  </>
                )}
                {material && (
                  <td className="px-3 py-2.5">
                    <MaterialCell st={materialOf(r.s)} onOpen={(st) => onMaterial?.(st)} />
                  </td>
                )}
                <td className="px-3 py-2.5">
                  <span className={r.state.cls}>{r.state.label}</span>
                </td>
                {onRecord && <td className="px-3 py-2 text-right">{recordButton(r.s)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* On a phone: a card a stage. */}
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.s.id} className={cn('border-border bg-card rounded-lg border p-3', r.s.skippedAt && 'opacity-60')}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="text-muted-foreground mr-1.5 text-xs tabular-nums">{r.i + 1}.</span>
                <span className="text-foreground font-semibold">{r.s.name}</span>
                <div className="text-muted-foreground text-xs">{holderOf(r.s)}</div>
              </div>
              <span className={cn(r.state.cls, 'shrink-0')}>{r.state.label}</span>
            </div>
            {r.out ? (
              <div className="mt-2">
                <OutsideFigures o={r.out} />
              </div>
            ) : (
            <div className="mt-2 grid grid-cols-4 gap-2 text-center">
              {(
                [
                  ['Received', r.received],
                  ['In hand', r.inHand],
                  [r.s.last ? 'Packed' : 'Passed on', r.passed],
                  ['Damaged', r.waste],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="bg-secondary/50 rounded-md px-1 py-1.5">
                  <div className={cn('text-sm font-semibold tabular-nums', label === 'Damaged' && value > 0 ? 'text-red-500' : 'text-foreground')}>{n(value)}</div>
                  <div className="text-muted-foreground text-xs">{label}</div>
                </div>
              ))}
            </div>
            )}
            {material && (
              <div className="mt-2">
                <MaterialCell st={materialOf(r.s)} onOpen={(st) => onMaterial?.(st)} />
              </div>
            )}
            {onRecord && !r.s.skippedAt && <div className="mt-2">{recordButton(r.s, true)}</div>}
          </li>
        ))}
      </ul>
    </>
  )
}
