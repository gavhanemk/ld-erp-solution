'use client'
import { useEffect, useState } from 'react'
import { ChevronDown, Clock3, Factory, FileText, Layers, Printer, Send, Truck, Undo2, type LucideIcon } from 'lucide-react'
import {
  cellKey,
  jobOutstanding,
  SAMPLE_REASON_MIN,
  type MakingCellKey,
  type MakingFigures,
  type MakingStep,
} from '@ld-erp/shared'
import Link from 'next/link'
import { api, apiErrorMessage, can, currentUser } from '@/lib/api'
import { cn, formatDate, formatRupees } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { Field } from './SampleSpecEditor'
import {
  makingBlocker,
  makingOf,
  receiveCheck,
  MAKING_UNDO_LABEL,
  stepFacts,
  stepDoneMessage,
  stepDoneNow,
  stepDoneText,
  stepFolds,
  stepStatus,
  type StepDoneResult,
} from './samplingFlow'
import { plural } from './specRules'
import type {
  Lookups,
  SampleJobWork,
  SampleRequest,
  SampleRound,
  SampleStage,
  SampleTransfer,
} from './types'

/*
 * The Making section: the round's route, a card for each step with where its
 * pieces stand colour by colour and size by size, what to do there now, and
 * the records made at it. Each record is made in a window of its own; every
 * figure comes from the same ledger the server checks against (makingOf).
 */

type UndoKind = keyof typeof MAKING_UNDO_LABEL
type Open =
  | { kind: 'WORK'; stageId: string }
  | { kind: 'SEND'; fromStageId: string }
  | { kind: 'RECEIVE'; transferId: string }
  | { kind: 'JOB_SEND'; stageId: string }
  | { kind: 'JOB_RETURN'; jobWorkId: string }
  | { kind: 'LABOUR'; stageId: string }
  | { kind: 'CHARGE'; jobWorkId: string; returnId: string }
  | { kind: 'UNDO'; undo: UndoKind; id: string; what: string }

/** Who is recording: the "by" boxes start with their name. */
const me = () => (currentUser()?.name as string | undefined) ?? ''
/** Today as the date box shows it. */
export const today = () => new Date().toLocaleDateString('en-CA')
const pieces = (n: number) => plural(n, 'piece')

export function SampleMaking({
  request,
  round,
  lookups,
  latest,
  canEdit,
  canCost,
  record,
  stepDone,
  say,
}: {
  request: SampleRequest
  round: SampleRound
  lookups: Lookups
  /** The request's latest round: only it is made. */
  latest: boolean
  /** Sampling edit permission on an open request. */
  canEdit: boolean
  /** Sampling edit permission, cancelled or not: labour is recorded either way. */
  canCost: boolean
  /** One making action; throws the server's sentence when refused. */
  record: (action: string, data: unknown) => Promise<SampleRequest>
  /** Step done at a step of our own floor; throws the server's sentence when refused. */
  stepDone: (stageId: string) => Promise<StepDoneResult>
  /** What the page says once a record is saved. */
  say: (message: string) => void
}) {
  const [open, setOpen] = useState<Open | null>(null)
  const steps = makingOf(round)
  const sizeName = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? 'Size no longer in use'
  const cellName = (c: MakingCellKey) => `${c.colour} · ${sizeName(c.sizeId)}`
  // Making is recorded on the latest released round until QC is recorded.
  // Nothing that costs is recorded while the costs are finalised (COST_FINAL).
  const costFinal = !!request.costFinalisedAt
  const making =
    canEdit && latest && round.state === 'RELEASED' && !round.qc && !request.cancelledAt && !costFinal
  const blocker = makingBlocker(round)
  // Labour, once its bill is known: on any released round until handover,
  // after a cancellation too (the server allows it), never on final costs.
  const costing = canCost && !request.rounds.some((r) => r.handover) && !costFinal
  const stageOf = (id: string) => round.stages.find((s) => s.id === id)
  const saved = async (action: string, data: unknown, message: (r: SampleRequest) => string) => {
    const updated = await record(action, data)
    setOpen(null)
    say(message(updated))
  }

  if (!round.stages.length)
    return <p>Release the specification to prepare its making route.</p>

  const openWindow = (() => {
    if (!open) return null
    const close = () => setOpen(null)
    switch (open.kind) {
      case 'WORK': {
        const i = round.stages.findIndex((s) => s.id === open.stageId)
        return (
          <WorkWindow
            stage={round.stages[i]}
            step={steps[i]}
            defaultBy={lookups.contractors.find((c) => c.id === round.stages[i].contractorId)?.name ?? me()}
            cellName={cellName}
            onClose={close}
            save={(d) =>
              saved('STEP_WORK', d, () => `Work at ${round.stages[i].name} recorded. The next action is shown below.`)
            }
          />
        )
      }
      case 'SEND': {
        const i = round.stages.findIndex((s) => s.id === open.fromStageId)
        const to = round.stages[i + 1]
        return (
          <SendWindow
            from={round.stages[i]}
            to={to}
            step={steps[i]}
            cellName={cellName}
            onClose={close}
            save={(d) =>
              saved('STEP_SEND', d, () =>
                (round.stages[i].departmentId ?? null) === (to.departmentId ?? null)
                  ? `Handed on to ${to.name}, and counted in there with it.`
                  : `Handed on to ${to.name}. They count the pieces in when they arrive.`
              )
            }
          />
        )
      }
      case 'RECEIVE': {
        const t = round.transfers.find((x) => x.id === open.transferId)!
        return (
          <ReceiveWindow
            transfer={t}
            from={stageOf(t.fromStageId)!}
            to={stageOf(t.toStageId)!}
            cellName={cellName}
            onClose={close}
            save={(d) => saved('STEP_RECEIVE', d, () => `Counted in at ${stageOf(t.toStageId)!.name}.`)}
          />
        )
      }
      case 'JOB_SEND': {
        const i = round.stages.findIndex((s) => s.id === open.stageId)
        return (
          <JobSendWindow
            requestId={request.id}
            forText={`Sample ${request.number} · Round ${round.revision}`}
            stage={round.stages[i]}
            step={steps[i]}
            lookups={lookups}
            cellName={cellName}
            onClose={close}
            save={(d) =>
              saved('JOB_SEND', d, (r) => {
                const job = r.rounds.find((x) => x.id === round.id)?.jobWorks.at(-1)
                return `Sent to ${job?.vendor?.name ?? 'the unit'} on ${job?.number ?? 'a job-work challan'}. Print the challan from ${round.stages[i].name} to go with the pieces.`
              })
            }
          />
        )
      }
      case 'JOB_RETURN': {
        const job = round.jobWorks.find((j) => j.id === open.jobWorkId)!
        return (
          <JobReturnWindow
            job={job}
            stage={stageOf(job.stageId)!}
            cellName={cellName}
            showCharge={round.stages.some((s) => s.labourAmount !== undefined)}
            onClose={close}
            save={(d) => saved('JOB_RETURN', d, () => `Recorded what came back on ${job.number}.`)}
          />
        )
      }
      case 'CHARGE': {
        const job = round.jobWorks.find((j) => j.id === open.jobWorkId)!
        const ret = job.returns.find((r) => r.id === open.returnId)!
        return (
          <ChargeWindow
            job={job}
            receivedOn={ret.receivedOn}
            charge={Number(ret.chargeAmount ?? 0)}
            onClose={close}
            save={(reason, chargeAmount) =>
              saved('JOB_CHARGE', { returnId: ret.id, chargeAmount, reason }, () => `The charge on ${job.number} is corrected.`)
            }
          />
        )
      }
      case 'LABOUR': {
        const stage = stageOf(open.stageId)!
        return (
          <LabourWindow
            stage={stage}
            onClose={close}
            save={(d) => saved('STEP_LABOUR', d, () => `Labour for ${stage.name} saved.`)}
          />
        )
      }
      case 'UNDO':
        return (
          <UndoWindow
            what={open.what}
            cancel={open.undo === 'JOB_SEND'}
            onClose={close}
            save={(reason) =>
              saved('MAKING_UNDO', { kind: open.undo, id: open.id, reason }, () =>
                open.undo === 'JOB_SEND' ? `${open.what} cancelled.` : `${open.what}: taken back.`
              )
            }
          />
        )
    }
  })()

  return (
    <div className="space-y-4">
      {making && blocker && (
        <p className="bg-muted/40 flex items-start gap-2 rounded-lg p-3 text-sm">
          <Clock3 size={15} className="mt-0.5 shrink-0" />
          {blocker}
        </p>
      )}
      {round.qc && (
        <p className="text-muted-foreground text-sm">
          QC is recorded on this round, so its making is closed.
        </p>
      )}
      {round.stages.map((stage, i) => (
        <StepCard
          key={stage.id}
          round={round}
          stage={stage}
          index={i}
          steps={steps}
          lookups={lookups}
          cellName={cellName}
          making={making}
          blocked={!!blocker && i === 0}
          costing={costing}
          onOpen={setOpen}
          onDone={async () => say(stepDoneMessage(await stepDone(stage.id)))}
        />
      ))}
      {openWindow}
    </div>
  )
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{value || '—'}</dd>
    </div>
  )
}
const STATUS_BADGE: Record<string, string> = {
  Done: 'badge-success',
  'Done, to hand on': 'badge-info',
  'Recorded whole': 'badge-success',
  'In progress': 'badge-warning',
  'Not started': 'badge-neutral',
}

function StepCard({
  round,
  stage,
  index,
  steps,
  lookups,
  cellName,
  making,
  blocked,
  costing,
  onOpen,
  onDone,
}: {
  round: SampleRound
  stage: SampleStage
  index: number
  steps: MakingStep[]
  lookups: Lookups
  cellName: (c: MakingCellKey) => string
  making: boolean
  /** The first step, waiting on material. */
  blocked: boolean
  costing: boolean
  onOpen: (o: Open) => void
  /** Step done here: throws the server's sentence when refused. */
  onDone: () => Promise<void>
}) {
  const [more, setMore] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [doneError, setDoneError] = useState('')
  const step = steps[index]
  const f = stepFacts(stage, lookups)
  const next = round.stages[index + 1]
  const status = stepStatus(step, !!next)
  const t = step.total
  // Finished: one line with what it came to; its name opens it again.
  const folds = stepFolds(status)
  const [unfolded, setUnfolded] = useState(!folds)
  useEffect(() => setUnfolded(!folds), [folds])
  const doneLine = step.wholeStep
    ? `Recorded whole: ${stage.doneQty ?? 0} done · ${stage.rejectedQty ?? 0} rejected${stage.completedAt ? ` · ${formatDate(stage.completedAt)}` : ''}`
    : `Done: ${pieces(t.done)}${t.rejected ? `, ${t.rejected} rejected` : ''}${next ? `, handed on to ${next.name}.` : ', ready for QC.'}${stage.completedAt ? ` ${formatDate(stage.completedAt)}.` : ''}`
  const incoming = round.transfers.filter((x) => x.toStageId === stage.id && !x.undoneAt && !x.receivedOn)
  const jobs = round.jobWorks.filter((j) => j.stageId === stage.id)
  const charges = jobs
    .filter((j) => !j.cancelledAt)
    .flatMap((j) => j.returns.filter((r) => !r.undoneAt))
    .reduce((s, r) => s + Number(r.chargeAmount ?? 0), 0)
  const showLabour = stage.labourAmount !== undefined
  const labour = showLabour && (
    <Fact
      label={f.outside ? 'Labour · unit’s charges' : 'Labour'}
      value={
        f.outside
          ? `${formatRupees(+(stage.labourAmount ?? 0))} · ${formatRupees(charges)}`
          : formatRupees(+(stage.labourAmount ?? 0))
      }
    />
  )
  // Only work at the first step, and sending its pieces out from the grid, wait on
  // material (STEP_WORK, JOB_SEND); pieces already made go on regardless.
  const canRecord = making && !step.wholeStep
  const canWork = canRecord && !blocked
  // One click on our own floor: what waits here taken in, worked and handed on.
  const now = stepDoneNow(round, steps, index)
  const showDone = !!now && (index === 0 ? canWork : canRecord)
  const finish = async () => {
    setFinishing(true)
    setDoneError('')
    try {
      await onDone()
    } catch (e) {
      setDoneError(e instanceof Error ? e.message : apiErrorMessage(e))
    } finally {
      setFinishing(false)
    }
  }
  // Part of a step, rejects or a shortfall: the step's own windows, behind More
  // while Step done covers the step.
  const detail = [
    canWork && !step.outside && t.here > 0 && (
      <button key="work" type="button" className="btn-secondary" onClick={() => onOpen({ kind: 'WORK', stageId: stage.id })}>
        Record part or rejects
      </button>
    ),
    ...(making
      ? incoming.map((x) => (
          <button key={x.id} type="button" className="btn-secondary" onClick={() => onOpen({ kind: 'RECEIVE', transferId: x.id })}>
            Count in {pieces(x.cells.reduce((s, c) => s + c.qty, 0))} from {round.stages.find((s) => s.id === x.fromStageId)?.name}
          </button>
        ))
      : []),
    canRecord && t.ready > 0 && next && next.execution !== 'OUTSOURCED' && (
      <button key="send" type="button" className="btn-secondary" onClick={() => onOpen({ kind: 'SEND', fromStageId: stage.id })}>
        Hand on to {next.name}
      </button>
    ),
  ].filter(Boolean)
  const doneBy = lookups.contractors.find((c) => c.id === stage.contractorId)?.name ?? ''
  return (
    <div className="glass-card space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {folds ? (
          <h2 className="font-semibold">
            <button
              type="button"
              aria-expanded={unfolded}
              onClick={() => setUnfolded((u) => !u)}
              className="flex items-center gap-2 text-left"
            >
              <ChevronDown
                size={16}
                className={cn('text-muted-foreground shrink-0 transition-transform', !unfolded && '-rotate-90')}
              />
              {stage.sequence}. {stage.name}
            </button>
          </h2>
        ) : (
          <h2 className="font-semibold">
            {stage.sequence}. {stage.name}
          </h2>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className={f.outside ? 'badge-purple' : 'badge-neutral'}>{f.doneAt}</span>
          <span className={STATUS_BADGE[status]}>{status}</span>
        </div>
      </div>
      {folds && !unfolded ? (
        <p className="text-muted-foreground text-sm">{doneLine}</p>
      ) : (
        <>
          {f.process ? (
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Fact label="Process" value={f.process} />
              <Fact label="Department" value={f.department || 'Not set'} />
              <Fact label={f.outside ? 'Outside unit' : 'Contractor'} value={f.who} />
              {labour}
              {f.instructions && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <Fact label="Instructions" value={f.instructions} />
                </div>
              )}
            </dl>
          ) : (
            <>
              <p className="text-muted-foreground text-xs">
                Released before routes named a process: the step’s name is its record.
              </p>
              {labour && <dl>{labour}</dl>}
            </>
          )}

          {step.wholeStep ? (
            <p className="text-sm">
              Recorded whole before work was recorded by colour and size: {stage.doneQty ?? 0} done ·{' '}
              {stage.rejectedQty ?? 0} rejected
              {stage.responsible ? ` · ${stage.responsible}` : ''}
              {stage.completedAt ? ` · ${formatDate(stage.completedAt)}` : ''}
              {stage.notes ? ` · ${stage.notes}` : ''}
            </p>
          ) : step.started || step.total.toSend > 0 ? (
            <CellTable step={step} cellName={cellName} />
          ) : (
            <p className="text-muted-foreground text-sm">
              {index === 0 ? 'Nothing recorded yet.' : `Waiting for pieces from ${round.stages[index - 1].name}.`}
            </p>
          )}

          {step.complete && !step.wholeStep && (
            <p className="text-muted-foreground text-sm">
              {!next
                ? `Done: ${pieces(t.done)} finished${t.rejected ? `, ${t.rejected} rejected` : ''}, ready for QC.`
                : t.ready > 0
                  ? `Every piece that reached it is worked: ${t.done} done${t.rejected ? `, ${t.rejected} rejected` : ''}; ${t.ready} still to go on to ${next.name}.`
                  : `Done: ${pieces(t.done)}${t.rejected ? `, ${t.rejected} rejected` : ''}, handed on to ${next.name}.`}
              {stage.completedAt && !(next && t.ready > 0) ? ` ${formatDate(stage.completedAt)}.` : ''}
            </p>
          )}
          {making && blocked && (
            <p className="text-muted-foreground text-xs">
              Issue the material first, or mark what is not needed.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {showDone && (
              <>
                <button type="button" className="btn-primary" disabled={finishing} onClick={() => void finish()}>
                  {finishing ? 'Saving…' : 'Step done'}
                </button>
                <span className="text-muted-foreground text-sm">{stepDoneText(now!, doneBy)}</span>
              </>
            )}
            {canRecord && t.ready > 0 && next?.execution === 'OUTSOURCED' && (
              <button type="button" className="btn-primary" onClick={() => onOpen({ kind: 'JOB_SEND', stageId: next.id })}>
                Send out for {next.name}
              </button>
            )}
            {(index === 0 ? canWork : canRecord) && step.outside && t.toSend > 0 && (
              <button type="button" className="btn-primary" onClick={() => onOpen({ kind: 'JOB_SEND', stageId: stage.id })}>
                Send out to the unit
              </button>
            )}
            {making &&
              jobs
                .filter((j) => !j.cancelledAt && jobOutstanding(j).some((c) => c.out > 0))
                .map((j) => (
                  <button
                    key={j.id}
                    type="button"
                    className="btn-primary"
                    onClick={() => onOpen({ kind: 'JOB_RETURN', jobWorkId: j.id })}
                  >
                    Receive from {j.vendor?.name ?? 'the unit'} ({j.number})
                  </button>
                ))}
            {costing && showLabour && (
              <button type="button" className="btn-ghost" onClick={() => onOpen({ kind: 'LABOUR', stageId: stage.id })}>
                {Number(stage.labourAmount) > 0 ? 'Change labour' : 'Enter labour'}
              </button>
            )}
            {showDone && detail.length > 0 && (
              <button type="button" className="btn-ghost text-xs" aria-expanded={more} onClick={() => setMore((m) => !m)}>
                {more ? 'Less' : 'More'}
              </button>
            )}
          </div>
          {doneError && <p className="text-destructive text-sm">{doneError}</p>}
          {detail.length > 0 && (!showDone || more) && <div className="flex flex-wrap gap-2">{detail}</div>}

          <StepRecords
            round={round}
            stage={stage}
            jobs={jobs}
            cellName={cellName}
            making={making}
            costing={costing}
            showCharge={showLabour}
            onOpen={onOpen}
          />
        </>
      )}
    </div>
  )
}

/** Where each colour and size stands at the step. */
function CellTable({ step, cellName }: { step: MakingStep; cellName: (c: MakingCellKey) => string }) {
  type Column = [string, keyof MakingFigures]
  // A column only when something is in it: short and on-the-way are rare.
  const some = (k: keyof MakingFigures) => step.cells.some((c) => c[k] > 0)
  const cols: Column[] = step.outside
    ? (
        [
          ['To go out', 'toSend'],
          ['Sent out', 'received'],
          ['With unit', 'atUnit'],
          ['Accepted', 'done'],
          ['Rejected', 'rejected'],
          ['Handed on', 'sentOn'],
        ] as Column[]
      ).filter(([, k]) => k !== 'toSend' || some(k))
    : (
        [
          ['Arrived', 'received'],
          ['On the way', 'coming'],
          ['Short', 'short'],
          ['Done', 'done'],
          ['Rejected', 'rejected'],
          ['Here', 'here'],
          ['Handed on', 'sentOn'],
        ] as Column[]
      ).filter(([, k]) => (k === 'coming' || k === 'short' ? some(k) : true))
  return (
    <div className="overflow-x-auto">
      <table className="data-table w-full">
        <thead>
          <tr>
            <th>Colour · size</th>
            {cols.map(([head]) => (
              <th key={head} className="text-right">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {step.cells.map((c) => (
            <tr key={cellKey(c)}>
              <td>{cellName(c)}</td>
              {cols.map(([head, k]) => (
                <td key={head} className="text-right tabular-nums">
                  {c[k] || '—'}
                </td>
              ))}
            </tr>
          ))}
          {step.cells.length > 1 && (
            <tr className="font-semibold">
              <td>All</td>
              {cols.map(([head, k]) => (
                <td key={head} className="text-right tabular-nums">
                  {step.total[k] || '—'}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

/** What was recorded at the step, oldest first, each with its undo while making is open. */
function StepRecords({
  round,
  stage,
  jobs,
  cellName,
  making,
  costing,
  showCharge,
  onOpen,
}: {
  round: SampleRound
  stage: SampleStage
  jobs: SampleJobWork[]
  cellName: (c: MakingCellKey) => string
  making: boolean
  /** A unit's charge may be put right (JOB_CHARGE). */
  costing: boolean
  showCharge: boolean
  onOpen: (o: Open) => void
}) {
  const name = (id: string) => round.stages.find((s) => s.id === id)?.name ?? 'the next step'
  const cellsText = (cells: Array<MakingCellKey & { qty: number }>) =>
    cells.filter((c) => c.qty > 0).map((c) => `${cellName(c)} ${c.qty}`).join(', ')
  type Row = { key: string; at: string; text: string; gone: string | null; undo?: Open; extra?: React.ReactNode }
  const rows: Row[] = []
  for (const w of round.works.filter((x) => x.stageId === stage.id)) {
    const done = w.cells.reduce((s, c) => s + c.done, 0)
    const rejected = w.cells.reduce((s, c) => s + c.rejected, 0)
    rows.push({
      key: w.id,
      at: w.createdAt,
      text: `${formatDate(w.workedOn)} · Work: ${done} done${rejected ? `, ${rejected} rejected` : ''} by ${w.doneBy} (${w.cells
        .map(
          (c) =>
            `${cellName(c)}: ${[c.done ? `${c.done} done` : '', c.rejected ? `${c.rejected} rejected` : '']
              .filter(Boolean)
              .join(', ')}`
        )
        .join('; ')})${w.notes ? ` · ${w.notes}` : ''}`,
      gone: w.undoneAt ? `taken back: ${w.undoneReason}` : null,
      undo: { kind: 'UNDO', undo: 'WORK', id: w.id, what: `Work at ${stage.name} by ${w.doneBy}` },
    })
  }
  for (const x of round.transfers.filter((t) => t.fromStageId === stage.id)) rows.push(transferRow(x))
  function transferRow(x: SampleTransfer): Row {
    const sent = x.cells.reduce((s, c) => s + c.qty, 0)
    const got = x.receivedCells?.reduce((s, c) => s + c.qty, 0)
    return {
      key: x.id,
      at: x.createdAt,
      text: `${formatDate(x.sentOn)} · Handed on to ${name(x.toStageId)}: ${pieces(sent)} by ${x.sentBy} (${cellsText(x.cells)}) · ${
        x.receivedOn
          ? `counted in ${formatDate(x.receivedOn)} by ${x.receivedBy}${got !== sent ? `, ${sent - (got ?? 0)} short: ${x.shortReason}` : ''}`
          : 'not counted in yet'
      }`,
      gone: x.undoneAt ? `taken back: ${x.undoneReason}` : null,
      undo: { kind: 'UNDO', undo: 'TRANSFER', id: x.id, what: `Hand-on to ${name(x.toStageId)} of ${pieces(sent)}` },
    }
  }
  for (const j of jobs) {
    const sent = j.cells.reduce((s, c) => s + c.qty, 0)
    rows.push({
      key: j.id,
      at: j.createdAt,
      text: `${j.number} · ${formatDate(j.sentOn)} · ${pieces(sent)} to ${j.vendor?.name ?? 'the unit'} by ${j.sentBy} (${cellsText(j.cells)})${
        j.expectedBack ? ` · due back ${formatDate(j.expectedBack)}` : ''
      }`,
      gone: j.cancelledAt ? `cancelled: ${j.cancelReason}` : null,
      undo: j.returns.some((r) => !r.undoneAt)
        ? undefined
        : { kind: 'UNDO', undo: 'JOB_SEND', id: j.id, what: `Challan ${j.number}` },
      extra: (
        <>
          <a
            className="btn-ghost text-xs"
            href={`/print/sample-job-work/${j.id}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Printer size={13} /> Challan
          </a>
          {/* The same challan among Job Work Out's, for whoever sees that page. */}
          {can('inventory.job-work', 'view') && (
            <Link className="btn-ghost text-xs" href={`/inventory/job-work?view=challans&jw=${encodeURIComponent(j.number)}#sample-challans`}>
              In Job Work Out
            </Link>
          )}
        </>
      ),
    })
    for (const r of j.returns) {
      const accepted = r.cells.reduce((s, c) => s + c.accepted, 0)
      const rejected = r.cells.reduce((s, c) => s + c.rejected, 0)
      rows.push({
        key: r.id,
        at: r.createdAt,
        text: `${j.number} · ${formatDate(r.receivedOn)} · Back: ${accepted} accepted${rejected ? `, ${rejected} rejected` : ''}${
          r.theirChallanNo ? ` · their challan ${r.theirChallanNo}` : r.noDocumentReason ? ` · no document: ${r.noDocumentReason}` : ''
        }${showCharge && r.chargeAmount !== undefined && Number(r.chargeAmount) > 0 ? ` · charged ${formatRupees(+r.chargeAmount)}` : ''}${
          r.notes ? ` · ${r.notes}` : ''
        }`,
        gone: r.undoneAt ? `taken back: ${r.undoneReason}` : null,
        undo: { kind: 'UNDO', undo: 'JOB_RETURN', id: r.id, what: `Receipt on ${j.number} from ${j.vendor?.name ?? 'the unit'}` },
        extra:
          costing && showCharge && !r.undoneAt && !j.cancelledAt ? (
            <button
              type="button"
              className="btn-ghost text-xs"
              aria-label={`Change the charge on ${j.number}, ${formatDate(r.receivedOn)}`}
              onClick={() => onOpen({ kind: 'CHARGE', jobWorkId: j.id, returnId: r.id })}
            >
              Change charge
            </button>
          ) : undefined,
      })
    }
  }
  if (!rows.length) return null
  rows.sort((a, b) => a.at.localeCompare(b.at))
  return (
    <details className="text-sm" open={!round.stages.find((s) => s.id === stage.id)?.completedAt}>
      <summary className="text-muted-foreground cursor-pointer text-xs font-medium">
        Records at this step ({rows.filter((r) => !r.gone).length})
      </summary>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center justify-between gap-2">
            <span className={r.gone ? 'text-muted-foreground line-through' : ''}>{r.text}</span>
            <span className="flex items-center gap-1">
              {r.gone && <span className="text-muted-foreground text-xs">{r.gone}</span>}
              {r.extra}
              {making && !r.gone && r.undo && (
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  aria-label={`${undoWord(r.undo)}: ${r.undo.kind === 'UNDO' ? r.undo.what : ''}`}
                  onClick={() => onOpen(r.undo!)}
                >
                  {undoWord(r.undo)}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** A challan is cancelled; any other record is taken back. */
const undoWord = (o: Open) => (o.kind === 'UNDO' && o.undo === 'JOB_SEND' ? 'Cancel' : 'Take back')

// ── Windows ───────────────────────────────────────────────────────────────────

/**
 * A Sampling window, drawn as the Masters forms are: the main button in the
 * title bar and the footer, Ctrl+S to save, and what is filled in on a white
 * panel under a heading. One panel titled `section` by default; a window
 * that brings its own panels (one a colour) says `sections`.
 */
export function MakingWindow({
  id,
  title,
  subtitle,
  submit,
  note,
  busy,
  error,
  onClose,
  onSubmit,
  width = 'max-w-3xl',
  icon = Factory,
  closeLabel = 'Cancel',
  section = 'Details',
  sections = false,
  children,
}: {
  id: string
  title: string
  subtitle: string
  submit: string
  note?: string
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: () => void
  width?: string
  icon?: LucideIcon
  /** The footer's close button; 'Keep it' where Cancel would be the window's own action. */
  closeLabel?: string
  /** The heading of the one panel the window's boxes sit on. */
  section?: string
  /** The children are panels already (`Section`s): no panel round them. */
  sections?: boolean
  children: React.ReactNode
}) {
  return (
    <FormFrame
      icon={icon}
      title={title}
      subtitle={subtitle}
      width={width}
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="submit" form={id} className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : submit}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          {closeLabel}
        </button>
      }
      footerNote={note}
    >
      <form
        id={id}
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onSubmit()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          {sections ? (
            children
          ) : (
            <Section icon={icon} title={section}>
              <div className="space-y-3">{children}</div>
            </Section>
          )}
        </fieldset>
      </form>
    </FormFrame>
  )
}

/** Saving a window: busy while it goes, the server's sentence where it was typed. */
export function useSave() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (problem: string, go: () => Promise<void>) => {
    if (problem) return setError(problem)
    setBusy(true)
    setError('')
    try {
      await go()
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      setBusy(false)
    }
  }
  return { busy, error, run }
}

/** One row per colour and size, with a number box for each column. */
export function CellInputs({
  rows,
  columns,
  values,
  onChange,
}: {
  rows: Array<{ key: string; label: string; hint: string; max?: number }>
  columns: Array<{ key: string; head: string }>
  values: Record<string, Record<string, string>>
  onChange: (row: string, col: string, value: string) => void
}) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table w-full">
        <thead>
          <tr>
            <th>Colour · size</th>
            {columns.map((c) => (
              <th key={c.key} className="text-right">
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <span className="font-medium">{r.label}</span>
                <span className="text-muted-foreground block text-xs">{r.hint}</span>
              </td>
              {columns.map((c) => (
                <td key={c.key} className="w-32">
                  <StepInput
                    className="form-input h-9 text-right"
                    aria-label={`${c.head}, ${r.label}`}
                    max={r.max}
                    value={values[r.key]?.[c.key] ?? ''}
                    onValueChange={(v) => onChange(r.key, c.key, v)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
export const num = (v: string | undefined) => (v === undefined || v === '' ? 0 : Number(v))
export const whole = (v: number) => Number.isInteger(v) && v >= 0
/**
 * The boxes of a window, cell by cell. With `split`, what is typed as rejected
 * comes off the first column (done, accepted) up to the cell's pieces, so the
 * two never add up to more than are there.
 */
export function useGrid(
  initial: Record<string, Record<string, string>>,
  split?: { from: string; rejected: string; max: (row: string) => number }
) {
  const [values, setValues] = useState(initial)
  const set = (row: string, col: string, v: string) =>
    setValues((was) => {
      const next = { ...was[row], [col]: v }
      if (split && col === split.rejected)
        next[split.from] = String(Math.max(0, split.max(row) - (v === '' ? 0 : Number(v) || 0)))
      return { ...was, [row]: next }
    })
  return { values, set }
}
export const DateField = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <Field label={label} required>
    <input className="form-input" type="date" max={today()} value={value} onChange={(e) => onChange(e.target.value)} />
  </Field>
)

function WorkWindow({
  stage,
  step,
  defaultBy,
  cellName,
  onClose,
  save,
}: {
  stage: SampleStage
  step: MakingStep
  defaultBy: string
  cellName: (c: MakingCellKey) => string
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const cells = step.cells.filter((c) => c.here > 0)
  const grid = useGrid(Object.fromEntries(cells.map((c) => [cellKey(c), { done: String(c.here), rejected: '' }])), {
    from: 'done',
    rejected: 'rejected',
    max: (row) => cells.find((c) => cellKey(c) === row)?.here ?? 0,
  })
  const [doneBy, setDoneBy] = useState(defaultBy)
  const [on, setOn] = useState(today())
  const [notes, setNotes] = useState('')
  const s = useSave()
  const rows = cells.map((c) => {
    const v = grid.values[cellKey(c)] ?? {}
    return { c, done: num(v.done), rejected: num(v.rejected) }
  })
  const rejected = rows.reduce((t, r) => t + r.rejected, 0)
  const submit = () =>
    s.run(
      rows.some((r) => !whole(r.done) || !whole(r.rejected))
        ? 'Pieces are whole numbers.'
        : rows.find((r) => r.done + r.rejected > r.c.here)
          ? `Only ${rows.find((r) => r.done + r.rejected > r.c.here)!.c.here} of ${cellName(rows.find((r) => r.done + r.rejected > r.c.here)!.c)} are here.`
          : !rows.some((r) => r.done + r.rejected > 0)
            ? 'Say how many pieces were done or rejected.'
            : !doneBy.trim()
              ? 'Say who did the work.'
              : rejected > 0 && notes.trim().length < SAMPLE_REASON_MIN
                ? 'Say what was wrong with the rejected pieces.'
                : '',
      () =>
        save({
          stageId: stage.id,
          cells: rows
            .filter((r) => r.done + r.rejected > 0)
            .map((r) => ({ colour: r.c.colour, sizeId: r.c.sizeId, done: r.done, rejected: r.rejected })),
          doneBy: doneBy.trim(),
          workedOn: on || undefined,
          notes: notes.trim(),
        })
    )
  return (
    <MakingWindow
      id="sample-work-form"
      title={`Record work · ${stage.name}`}
      subtitle={`${pieces(step.total.here)} here to work on`}
      submit="Save work"
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
        <Field label="Done by" required>
          <input className="form-input" maxLength={100} value={doneBy} autoFocus onChange={(e) => setDoneBy(e.target.value)} />
        </Field>
        <DateField label="Date" value={on} onChange={setOn} />
      </div>
      <CellInputs
        rows={cells.map((c) => ({ key: cellKey(c), label: cellName(c), hint: `${c.here} here`, max: c.here }))}
        columns={[
          { key: 'done', head: 'Done' },
          { key: 'rejected', head: 'Rejected' },
        ]}
        values={grid.values}
        onChange={grid.set}
      />
      <Field label={rejected > 0 ? 'What was wrong with the rejected pieces' : 'Note'} required={rejected > 0}>
        <textarea className="form-input" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </MakingWindow>
  )
}

function SendWindow({
  from,
  to,
  step,
  cellName,
  onClose,
  save,
}: {
  from: SampleStage
  to: SampleStage
  step: MakingStep
  cellName: (c: MakingCellKey) => string
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const cells = step.cells.filter((c) => c.ready > 0)
  const grid = useGrid(Object.fromEntries(cells.map((c) => [cellKey(c), { qty: String(c.ready) }])))
  const [by, setBy] = useState(me)
  const [on, setOn] = useState(today())
  const [notes, setNotes] = useState('')
  const s = useSave()
  const rows = cells.map((c) => ({ c, qty: num(grid.values[cellKey(c)]?.qty) }))
  const sameDepartment = (from.departmentId ?? null) === (to.departmentId ?? null)
  const submit = () =>
    s.run(
      rows.some((r) => !whole(r.qty))
        ? 'Pieces are whole numbers.'
        : rows.find((r) => r.qty > r.c.ready)
          ? `Only ${rows.find((r) => r.qty > r.c.ready)!.c.ready} of ${cellName(rows.find((r) => r.qty > r.c.ready)!.c)} are done here.`
          : !rows.some((r) => r.qty > 0)
            ? 'Say how many pieces go on.'
            : !by.trim()
              ? 'Say who is handing them on.'
              : '',
      () =>
        save({
          fromStageId: from.id,
          cells: rows.filter((r) => r.qty > 0).map((r) => ({ colour: r.c.colour, sizeId: r.c.sizeId, qty: r.qty })),
          sentBy: by.trim(),
          sentOn: on || undefined,
          notes: notes.trim(),
        })
    )
  return (
    <MakingWindow
      id="sample-send-form"
      title={`Hand on to ${to.name}`}
      subtitle={`From ${from.name} · ${pieces(step.total.ready)} done here`}
      submit="Hand on"
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
        <Field label="Handed on by" required>
          <input className="form-input" maxLength={100} value={by} autoFocus onChange={(e) => setBy(e.target.value)} />
        </Field>
        <DateField label="Date" value={on} onChange={setOn} />
      </div>
      <CellInputs
        rows={cells.map((c) => ({ key: cellKey(c), label: cellName(c), hint: `${c.ready} done here`, max: c.ready }))}
        columns={[{ key: 'qty', head: 'Pieces' }]}
        values={grid.values}
        onChange={grid.set}
      />
      <Field label="Note">
        <input className="form-input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </MakingWindow>
  )
}

function ReceiveWindow({
  transfer,
  from,
  to,
  cellName,
  onClose,
  save,
}: {
  transfer: SampleTransfer
  from: SampleStage
  to: SampleStage
  cellName: (c: MakingCellKey) => string
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const grid = useGrid(Object.fromEntries(transfer.cells.map((c) => [cellKey(c), { qty: String(c.qty) }])))
  const [by, setBy] = useState(me)
  const [on, setOn] = useState(today())
  const [reason, setReason] = useState('')
  const s = useSave()
  const rows = transfer.cells.map((c) => ({ c, qty: num(grid.values[cellKey(c)]?.qty) }))
  const short = rows.reduce((t, r) => t + Math.max(0, r.c.qty - r.qty), 0)
  const submit = () =>
    s.run(
      rows.some((r) => !whole(r.qty))
        ? 'Pieces are whole numbers.'
        : rows.find((r) => r.qty > r.c.qty)
          ? `Only ${rows.find((r) => r.qty > r.c.qty)!.c.qty} of ${cellName(rows.find((r) => r.qty > r.c.qty)!.c)} were sent.`
          : !by.trim()
            ? 'Say who counted them in.'
            : short > 0 && reason.trim().length < SAMPLE_REASON_MIN
              ? 'Say why fewer pieces arrived than were sent.'
              : '',
      () =>
        save({
          transferId: transfer.id,
          cells: rows.map((r) => ({ colour: r.c.colour, sizeId: r.c.sizeId, qty: r.qty })),
          receivedBy: by.trim(),
          receivedOn: on || undefined,
          shortReason: short > 0 ? reason.trim() : '',
        })
    )
  return (
    <MakingWindow
      id="sample-receive-form"
      title={`Count in at ${to.name}`}
      subtitle={`From ${from.name} · sent ${formatDate(transfer.sentOn)} by ${transfer.sentBy}`}
      submit="Count in"
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
        <Field label="Counted in by" required>
          <input className="form-input" maxLength={100} value={by} autoFocus onChange={(e) => setBy(e.target.value)} />
        </Field>
        <DateField label="Date" value={on} onChange={setOn} />
      </div>
      <CellInputs
        rows={transfer.cells.map((c) => ({ key: cellKey(c), label: cellName(c), hint: `${c.qty} sent`, max: c.qty }))}
        columns={[{ key: 'qty', head: 'Arrived' }]}
        values={grid.values}
        onChange={grid.set}
      />
      {short > 0 && (
        <Field label={`Why ${pieces(short)} did not arrive`} required>
          <input className="form-input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
    </MakingWindow>
  )
}

type EWay = { required: boolean; blocks: boolean; reason: string }
/** Whether an e-way bill is needed and why, in Job Work Out's words. */
function EWayBox({ eWay, asked }: { eWay: EWay | null; asked: boolean }) {
  if (!asked) return <p className="text-muted-foreground text-sm">Pick the job worker to see whether an e-way bill is needed.</p>
  if (!eWay) return <p className="text-muted-foreground text-sm">Checking whether an e-way bill is needed…</p>
  return (
    <p
      className={cn(
        'border-border rounded-lg border px-3 py-2 text-sm',
        eWay.blocks ? 'text-destructive' : eWay.required ? 'warn-text' : 'text-muted-foreground'
      )}
    >
      {eWay.blocks
        ? `${eWay.reason}. Send out is stopped without the number.`
        : eWay.required
          ? `${eWay.reason}. Add the number before the goods leave.`
          : eWay.reason}
    </p>
  )
}
const shown = 'form-input bg-muted/40 block cursor-default'

/**
 * Send out for job work, laid out as Job Work Out's own window (owner, 12 Dec
 * 2026): the job worker, the process and what it is for; the pieces with their
 * value; the dispatch details and the e-way bill, by Job Work Out's rule.
 */
function JobSendWindow({
  requestId,
  forText,
  stage,
  step,
  lookups,
  cellName,
  onClose,
  save,
}: {
  requestId: string
  /** "Sample SMP-2627-0006 · Round 1". */
  forText: string
  stage: SampleStage
  step: MakingStep
  lookups: Lookups
  cellName: (c: MakingCellKey) => string
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const cells = step.cells.filter((c) => c.toSend > 0)
  const grid = useGrid(Object.fromEntries(cells.map((c) => [cellKey(c), { qty: String(c.toSend), value: '' }])))
  // As Job Work Out sends: to a job worker; the unit the route names stays offered.
  const units = lookups.jobWorkers.filter((v) => v.isJobWorker || v.id === stage.vendorId)
  const [vendorId, setVendorId] = useState(units.some((v) => v.id === stage.vendorId) ? (stage.vendorId ?? '') : '')
  const [on, setOn] = useState(today())
  const [due, setDue] = useState('')
  const [vehicle, setVehicle] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayNo, setEWayNo] = useState('')
  const [eWayDate, setEWayDate] = useState('')
  const [notes, setNotes] = useState('')
  const s = useSave()
  const rows = cells.map((c) => {
    const v = grid.values[cellKey(c)] ?? {}
    return { c, qty: num(v.qty), value: v.value ?? '' }
  })
  const lineValue = (r: (typeof rows)[number]) =>
    r.value === '' ? 0 : Math.round(r.qty * Number(r.value) * 100) / 100
  const total = Math.round(rows.reduce((t, r) => t + lineValue(r), 0) * 100) / 100
  const valued = rows.some((r) => r.qty > 0 && r.value !== '')
  const sending = rows.reduce((t, r) => t + r.qty, 0)
  // Asked again as the job worker or the value changes.
  const [eWay, setEWay] = useState<EWay | null>(null)
  useEffect(() => {
    setEWay(null)
    if (!vendorId) return
    let live = true
    const t = setTimeout(() => {
      api
        .get<{ data: EWay }>(
          `/sampling/${requestId}/e-way-check?jobWorkerId=${encodeURIComponent(vendorId)}&value=${total}`
        )
        .then((res) => live && setEWay(res.data))
        .catch(() => live && setEWay(null))
    }, 400)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [requestId, vendorId, total])
  const cleanNo = eWayNo.replace(/\s+/g, '')
  const over = rows.find((r) => r.qty > r.c.toSend)
  const submit = () =>
    s.run(
      !vendorId
        ? 'Pick the job worker.'
        : rows.some((r) => !whole(r.qty))
          ? 'Pieces are whole numbers.'
          : over
            ? `Only ${over.c.toSend} of ${cellName(over.c)} can go out.`
            : !sending
              ? 'Say how many pieces go out.'
              : rows.some((r) => r.value !== '' && !(Number(r.value) >= 0))
                ? 'The value per piece is a sum in rupees.'
                : due && due < (on || today())
                  ? 'The day it is due back is before it goes out.'
                  : cleanNo && !/^\d{12}$/.test(cleanNo)
                    ? `${cleanNo} is not an e-way bill number: it is 12 digits.`
                    : eWay?.required && eWay.blocks && !cleanNo
                      ? `${eWay.reason}. Type the e-way bill number to send it out.`
                      : '',
      () =>
        save({
          stageId: stage.id,
          vendorId,
          // Each line keeps its own value per piece, so the challan prints it as given.
          cells: rows
            .filter((r) => r.qty > 0)
            .map((r) => ({
              colour: r.c.colour,
              sizeId: r.c.sizeId,
              qty: r.qty,
              ...(r.value === '' ? {} : { value: Math.round(Number(r.value) * 100) / 100 }),
            })),
          sentBy: me() || 'Sampling',
          sentOn: on || undefined,
          expectedBack: due || null,
          vehicleNo: vehicle.trim(),
          transporter: transporter.trim(),
          lrNumber: lrNumber.trim(),
          lrDate: lrDate || null,
          eWayBillNo: cleanNo,
          eWayBillDate: eWayDate || null,
          declaredValue: valued ? total : null,
          notes: notes.trim(),
        })
    )
  return (
    <MakingWindow
      id="sample-job-send-form"
      icon={Send}
      title="Send out for job work"
      subtitle={`${stage.name} · ${forText}`}
      submit="Send out"
      note={`${pieces(sending)} · ${valued ? formatRupees(total) : 'no commercial value'}`}
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="max-w-5xl"
      sections
    >
      <Section icon={Factory} title="Job worker">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Job worker" required>
            {units.length ? (
              <SmartSelect className="form-input" value={vendorId} autoFocus onChange={(e) => setVendorId(e.target.value)}>
                <option value="">Pick the job worker</option>
                {units.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </SmartSelect>
            ) : (
              <p className="warn-text text-sm">
                No job workers yet: switch on “Job worker” for a supplier in Masters → Suppliers.
              </p>
            )}
          </Field>
          <Field label="Process">
            <span className={shown}>{stepFacts(stage, lookups).process || stage.name}</span>
          </Field>
          <Field label="For">
            <span className={shown}>{forText}</span>
          </Field>
          <Field label="Due back" hint="As agreed with the job worker.">
            <input className="form-input" type="date" min={on || today()} value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
          <DateField label="Date sent" value={on} onChange={setOn} />
          <Field label="Sent by">
            <span className={shown}>{me() || '—'}</span>
          </Field>
          <div className="md:col-span-2">
            <Field label="Note">
              <input className="form-input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </div>
      </Section>
      <Section icon={Layers} title="Pieces">
        <div className="overflow-x-auto">
          <table className="data-table w-full">
            <thead>
              <tr>
                <th>Colour · size</th>
                <th className="text-right">Can go</th>
                <th className="text-right">Send now</th>
                <th className="text-right">Value per piece, ₹</th>
                <th className="text-right">Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={cellKey(r.c)}>
                  <td className="font-medium">{cellName(r.c)}</td>
                  <td className="text-right tabular-nums">{r.c.toSend}</td>
                  <td className="w-32">
                    <StepInput
                      className="form-input h-9 text-right"
                      aria-label={`Send now, ${cellName(r.c)}`}
                      max={r.c.toSend}
                      value={grid.values[cellKey(r.c)]?.qty ?? ''}
                      onValueChange={(v) => grid.set(cellKey(r.c), 'qty', v)}
                    />
                  </td>
                  <td className="w-36 min-w-[6.5rem]">
                    <StepInput
                      className="form-input h-9 text-right"
                      aria-label={`Value per piece, ${cellName(r.c)}`}
                      decimals
                      value={r.value}
                      onValueChange={(v) => grid.set(cellKey(r.c), 'value', v)}
                    />
                  </td>
                  <td className="text-right tabular-nums">{r.value === '' ? '—' : formatRupees(lineValue(r))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="table-totals">
                <td>Total</td>
                <td />
                <td className="text-right tabular-nums">{sending}</td>
                <td />
                <td className="text-right tabular-nums">{valued ? formatRupees(total) : '—'}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">Value left empty: no commercial value.</p>
      </Section>
      <Section icon={Truck} title="Dispatch">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Vehicle number">
            <input className="form-input" maxLength={30} value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
          </Field>
          <Field label="Transporter">
            <input className="form-input" maxLength={100} value={transporter} onChange={(e) => setTransporter(e.target.value)} />
          </Field>
          <Field label="LR number">
            <input className="form-input" maxLength={50} value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </Field>
          <Field label="LR date">
            <input className="form-input" type="date" max={today()} value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </Field>
          <div className="md:col-span-2 lg:col-span-4">
            <EWayBox eWay={eWay} asked={!!vendorId} />
          </div>
          <Field label="E-way bill no." hint="12 digits">
            <input className="form-input" maxLength={30} value={eWayNo} onChange={(e) => setEWayNo(e.target.value)} />
          </Field>
          <Field label="E-way bill date">
            <input className="form-input" type="date" max={today()} value={eWayDate} onChange={(e) => setEWayDate(e.target.value)} />
          </Field>
        </div>
      </Section>
    </MakingWindow>
  )
}

/**
 * Receive back, laid out as Job Work Out's own window (owner, 12 Dec 2026): the
 * receipt, their paperwork (or why an unregistered unit has none), and what
 * came back colour by colour and size by size, with the live check.
 */
function JobReturnWindow({
  job,
  stage,
  cellName,
  showCharge,
  onClose,
  save,
}: {
  job: SampleJobWork
  stage: SampleStage
  cellName: (c: MakingCellKey) => string
  /** Charges are entered by those who see them. */
  showCharge: boolean
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const out = jobOutstanding(job).filter((c) => c.out > 0)
  const grid = useGrid(Object.fromEntries(out.map((c) => [cellKey(c), { accepted: String(c.out), rejected: '' }])), {
    from: 'accepted',
    rejected: 'rejected',
    max: (row) => out.find((c) => cellKey(c) === row)?.out ?? 0,
  })
  const [on, setOn] = useState(today())
  const [theirs, setTheirs] = useState('')
  const [theirDate, setTheirDate] = useState('')
  const [noDocument, setNoDocument] = useState(false)
  const [why, setWhy] = useState('')
  const [vehicle, setVehicle] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [eWayNo, setEWayNo] = useState('')
  const [charge, setCharge] = useState('')
  const [notes, setNotes] = useState('')
  const s = useSave()
  const rows = out.map((c) => {
    const v = grid.values[cellKey(c)] ?? {}
    return { c, accepted: num(v.accepted), rejected: num(v.rejected) }
  })
  const rejected = rows.reduce((t, r) => t + r.rejected, 0)
  const live = receiveCheck(rows.map((r) => ({ out: r.c.out, accepted: r.accepted, rejected: r.rejected })))
  const cleanNo = eWayNo.replace(/\s+/g, '')
  const over = rows.find((r) => r.accepted + r.rejected > r.c.out)
  const submit = () =>
    s.run(
      rows.some((r) => !whole(r.accepted) || !whole(r.rejected))
        ? 'Pieces are whole numbers.'
        : over
          ? `Only ${over.c.out} of ${cellName(over.c)} are still out.`
          : !rows.some((r) => r.accepted + r.rejected > 0)
            ? 'Say how many pieces came back.'
            : (noDocument ? why.trim().length < 5 : !theirs.trim())
              ? 'Type their challan number — or, for an unregistered unit with no paper, say why there is none.'
              : cleanNo && !/^\d{12}$/.test(cleanNo)
                ? `${cleanNo} is not an e-way bill number: it is 12 digits.`
                : charge !== '' && !(Number(charge) >= 0)
                  ? 'The charge is a sum in rupees.'
                  : rejected > 0 && notes.trim().length < SAMPLE_REASON_MIN
                    ? 'Say what was wrong with the rejected pieces, or that they did not come back.'
                    : '',
      () =>
        save({
          jobWorkId: job.id,
          cells: rows
            .filter((r) => r.accepted + r.rejected > 0)
            .map((r) => ({ colour: r.c.colour, sizeId: r.c.sizeId, accepted: r.accepted, rejected: r.rejected })),
          receivedBy: me() || 'Sampling',
          receivedOn: on || undefined,
          theirChallanNo: noDocument ? '' : theirs.trim(),
          theirChallanDate: noDocument ? null : theirDate || null,
          noDocumentReason: noDocument ? why.trim() : '',
          vehicleNo: vehicle.trim(),
          lrNumber: lrNumber.trim(),
          eWayBillNo: cleanNo,
          chargeAmount: charge === '' ? 0 : Math.round(Number(charge) * 100) / 100,
          notes: notes.trim(),
        })
    )
  const receiving = rows.filter((r) => r.accepted + r.rejected > 0).length
  return (
    <MakingWindow
      id="sample-job-return-form"
      icon={Undo2}
      title="Receive back"
      subtitle={`${job.number} · ${stage.name} · sent ${formatDate(job.sentOn)}`}
      submit="Receive back"
      note={`${receiving} of ${plural(rows.length, 'colour · size line')} being received`}
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="max-w-5xl"
      sections
    >
      <Section icon={Undo2} title="Receipt">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Job worker">
            <span className={shown}>{job.vendor?.name ?? 'The unit'}</span>
          </Field>
          <DateField label="Receipt date" value={on} onChange={setOn} />
          <Field label="Received by">
            <span className={shown}>{me() || '—'}</span>
          </Field>
          {showCharge && (
            <Field label="Their charge, ₹">
              <StepInput className="form-input" decimals value={charge} onValueChange={setCharge} />
            </Field>
          )}
          <div className="md:col-span-2 lg:col-span-4">
            <Field label={rejected > 0 ? 'What was wrong with the rejected pieces' : 'Note'} required={rejected > 0}>
              <input className="form-input" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </div>
      </Section>
      <Section icon={FileText} title="Their paperwork">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2 lg:grid-cols-4">
          {noDocument ? (
            <div className="md:col-span-2">
              <Field label="Why there is no challan" required>
                <input className="form-input" maxLength={300} value={why} autoFocus onChange={(e) => setWhy(e.target.value)} />
              </Field>
            </div>
          ) : (
            <>
              <Field label="Their challan no." required hint="As on their paperwork">
                <input className="form-input" maxLength={50} value={theirs} autoFocus onChange={(e) => setTheirs(e.target.value)} />
              </Field>
              <Field label="Their challan date">
                <input className="form-input" type="date" max={today()} value={theirDate} onChange={(e) => setTheirDate(e.target.value)} />
              </Field>
            </>
          )}
          <label className="flex items-center gap-2 self-end pb-2 text-sm md:col-span-2">
            <input type="checkbox" checked={noDocument} onChange={(e) => setNoDocument(e.target.checked)} />
            No document — an unregistered unit
          </label>
          <Field label="Vehicle number">
            <input className="form-input" maxLength={30} value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
          </Field>
          <Field label="LR number">
            <input className="form-input" maxLength={50} value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </Field>
          <Field label="Their e-way bill no." hint="When they needed one">
            <input className="form-input" maxLength={30} value={eWayNo} onChange={(e) => setEWayNo(e.target.value)} />
          </Field>
        </div>
      </Section>
      <Section icon={Layers} title="What came back">
        <CellInputs
          rows={out.map((c) => ({ key: cellKey(c), label: cellName(c), hint: `Still out ${c.out}`, max: c.out }))}
          columns={[
            { key: 'accepted', head: 'Received' },
            { key: 'rejected', head: 'Rejected' },
          ]}
          values={grid.values}
          onChange={grid.set}
        />
        <p className={cn('mt-2 text-sm', live.ok ? 'text-primary' : 'text-destructive')}>{live.text}</p>
      </Section>
    </MakingWindow>
  )
}

function ChargeWindow({
  job,
  receivedOn,
  charge,
  onClose,
  save,
}: {
  job: SampleJobWork
  receivedOn: string
  charge: number
  onClose: () => void
  save: (reason: string, chargeAmount: number) => Promise<void>
}) {
  const [amount, setAmount] = useState(charge > 0 ? String(charge) : '')
  const [reason, setReason] = useState('')
  const s = useSave()
  const submit = () =>
    s.run(amount !== '' && !(Number(amount) >= 0) ? 'The charge is a sum in rupees.' : '', () =>
      save(reason.trim(), amount === '' ? 0 : Math.round(Number(amount) * 100) / 100)
    )
  return (
    <MakingWindow
      id="sample-charge-form"
      title={`Charge · ${job.number}`}
      subtitle={`${job.vendor?.name ?? 'The unit'} · back ${formatDate(receivedOn)}`}
      submit="Save charge"
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="max-w-xl"
    >
      <Field label="Their charge, ₹" required>
        <StepInput className="form-input" decimals autoFocus value={amount} onValueChange={setAmount} />
      </Field>
      <Field label="Why it changed">
        <input className="form-input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </MakingWindow>
  )
}

function LabourWindow({
  stage,
  onClose,
  save,
}: {
  stage: SampleStage
  onClose: () => void
  save: (d: unknown) => Promise<void>
}) {
  const [amount, setAmount] = useState(Number(stage.labourAmount) > 0 ? String(Number(stage.labourAmount)) : '')
  const [note, setNote] = useState(stage.labourNote ?? '')
  const s = useSave()
  const submit = () =>
    s.run(amount !== '' && !(Number(amount) >= 0) ? 'The labour is a sum in rupees.' : '', () =>
      save({
        stageId: stage.id,
        amount: amount === '' ? 0 : Math.round(Number(amount) * 100) / 100,
        note: note.trim(),
      })
    )
  return (
    <MakingWindow
      id="sample-labour-form"
      title={`Labour · ${stage.name}`}
      subtitle="What this step’s labour cost the sample"
      submit="Save labour"
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="max-w-xl"
    >
      <Field label="Labour, ₹" required>
        <StepInput className="form-input" decimals autoFocus value={amount} onValueChange={setAmount} />
      </Field>
      <Field label="Note">
        <input className="form-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </MakingWindow>
  )
}

function UndoWindow({
  what,
  cancel,
  onClose,
  save,
}: {
  what: string
  /** A challan: it is cancelled, and its number stays used. */
  cancel: boolean
  onClose: () => void
  save: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const s = useSave()
  const submit = () =>
    s.run(reason.trim().length < SAMPLE_REASON_MIN ? 'Say why, in a few words.' : '', () => save(reason.trim()))
  return (
    <MakingWindow
      id="sample-undo-form"
      title={cancel ? 'Cancel the challan' : 'Take back a making record'}
      subtitle={what}
      submit={cancel ? 'Cancel challan' : 'Take back'}
      note={
        cancel
          ? 'The challan stays on record, marked cancelled, and its number is not used again. Its pieces count as not sent.'
          : 'The record stays in the history, marked taken back; its pieces go back where they were.'
      }
      busy={s.busy}
      error={s.error}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="max-w-xl"
    >
      <Field label="Why" required hint="Entered by mistake, wrong count…">
        <textarea className="form-input" maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </MakingWindow>
  )
}
