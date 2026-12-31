'use client'

import Link from 'next/link'
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowRight, Check, Route } from 'lucide-react'

/**
 * A manufacturing order's window as steps, one tab each, in the order the
 * work goes: the order, its materials, its stages, and packing. Each tab is
 * ticked once its step is done, and the line under the tabs says the one
 * thing to do next. The routing comes in on the Stages tab: "Set up stages"
 * copies the style's routing onto this order.
 */
export interface MoFlowFacts {
  hasSalesOrder: boolean
  status: string
  requisitionsRaised: boolean
  /** The store has issued something for this order: enough to set up its stages. */
  materialsIssued: boolean
  /** Materials the BOM asks for, and how many of them are issued in full. */
  materialItems: number
  materialItemsIssued: number
  stagesSetUp: boolean
  cutStarted: boolean
  /** Cut the old way, from the order's own Cutting, before it had stages: those cutting numbers. */
  cutWithoutStages?: string[]
  planned: number
  packed: number
  /** Its sales order is over and nothing was made on it: all that is left is closing it. */
  orderClosed?: boolean
  /** Its number: Production Floor opens on it. */
  moNumber?: string
  /** Something on it goes to a job worker: the Job Work tab shows (job work design Part 2). */
  jobWork?: boolean
  /** Made whole by a job worker (complete outsource): the steps follow the work out and back, not our floor's stages. */
  completeOutsource?: boolean
  /** Its job work so far, from the Job work tab's figures: absent until read. */
  jw?: JobWorkFacts | null
}

/** A complete outsource's work, as the steps read it. */
export interface JobWorkFacts {
  /** A Job Work Out request is made; approved by the store; something has gone on a challan. */
  requested: boolean
  approved: boolean
  sent: boolean
  jobWorker: string | null
  /** Garments: to make, back so far, waiting at Incoming QC, still to come. */
  planned: number
  received: number
  atQc: number
  due: number
}

type FlowStepCard = { key: string; id: MoTab; label: string; hint: string; done: boolean; passed?: boolean; partly?: string }

export type MoTab = 'order' | 'materials' | 'stages' | 'jobwork' | 'packed'

const isFinished = (f: MoFlowFacts) =>
  f.status === 'COMPLETED' || f.status === 'CLOSED' || (f.planned > 0 && f.packed >= f.planned)

/**
 * An order cut the old way, from its own Cutting, before it had stages: the server refuses
 * stages for it (CUT_WITHOUT_ROUTE). No more cutting is recorded that way (6 Nov 2026), so it
 * carries on as it is. Said the same on the strip, the Stages tab and the job card; `where`
 * says where its cuttings can be cancelled from.
 */
export function oldCutNote(cuts: string[], packed: number, where = 'under Cutting on the Stages tab') {
  return `Cut the old way (${cuts.join(', ')}) before stages were set up, so this order carries on without stages: book what is packed in Inventory → Finished Goods In. ${
    packed > 0 ? 'Some of it is already packed, so it stays without stages.' : `To use stages instead, first cancel ${cuts.length === 1 ? 'that cutting' : 'those cuttings'} ${where}.`
  }`
}

/** Materials ticked only when every one is issued in full. */
const allIssued = (f: MoFlowFacts) => f.materialItems > 0 && f.materialItemsIssued >= f.materialItems

/**
 * `done` ticks a step; `passed` says the order has moved on from it. Materials
 * part issued are passed (stages can be set up) but not done.
 */
function stepsOf(f: MoFlowFacts): FlowStepCard[] {
  const finished = isFinished(f)
  const order: FlowStepCard = {
    key: 'order',
    id: 'order',
    label: 'Order',
    hint: f.hasSalesOrder ? 'Sales order, styles, sizes · release' : 'Styles, sizes · release',
    done: f.status !== 'DRAFT',
  }
  const packed: FlowStepCard = { key: 'packed', id: 'packed', label: 'Packed & dispatch', hint: 'Finished goods · challan', done: finished }
  /*
   * Made by a job worker (31 Dec 2026, the owner): "Step 1 Prepare materials, 2 Material Requisition / arrange
   * materials, 3 Job Work Out, 4 Job Worker Production, 5 Receive back and Incoming QC" — only what goes out and
   * comes back is tracked here, never the job worker's own production. Steps 3 to 5 open the Job work tab.
   */
  if (f.completeOutsource) {
    const jw = f.jw ?? null
    const allBack = !!jw && jw.received > 0 && jw.due <= 0
    return [
      order,
      {
        key: 'materials',
        id: 'materials',
        label: 'Materials',
        hint: 'Requisition · arrange',
        done: allIssued(f) || !!jw?.sent,
        passed: f.materialsIssued || !!jw?.requested,
        partly: f.materialsIssued && !allIssued(f) && !jw?.sent ? `Part issued · ${f.materialItemsIssued} of ${f.materialItems} in full` : undefined,
      },
      {
        key: 'jw-out',
        id: 'jobwork',
        label: 'Job Work Out',
        hint: 'Send materials to the job worker',
        done: !!jw?.sent,
        partly: jw?.requested && !jw.sent ? (jw.approved ? 'Approved · to send' : 'Waiting approval') : undefined,
      },
      {
        key: 'jw-make',
        id: 'jobwork',
        label: 'At job worker',
        hint: jw?.jobWorker ? `At ${jw.jobWorker}` : 'At the job worker',
        done: allBack,
        passed: !!jw && jw.received > 0,
        partly: jw && jw.received > 0 && jw.due > 0 ? `${jw.received} of ${jw.planned} back` : undefined,
      },
      {
        key: 'jw-back',
        id: 'jobwork',
        label: 'Back & QC',
        hint: 'Receive · Incoming QC',
        done: allBack && jw!.atQc <= 0,
        partly: jw && jw.atQc > 0 ? `${jw.atQc} pcs at QC` : undefined,
      },
      { key: 'stages', id: 'stages', label: 'Final QC & packing', hint: 'Our floor', done: finished },
      packed,
    ]
  }
  return [
    {
      key: 'order',
      id: 'order',
      label: 'Order',
      hint: f.hasSalesOrder ? 'Sales order, styles, sizes · release' : 'Styles, sizes · release',
      done: f.status !== 'DRAFT',
    },
    {
      key: 'materials',
      id: 'materials',
      label: 'Materials',
      hint: 'Ask the store · issued',
      done: allIssued(f),
      passed: f.materialsIssued,
      partly: f.materialsIssued && !allIssued(f) ? `Part issued · ${f.materialItemsIssued} of ${f.materialItems} in full` : undefined,
    },
    // The third step, before production (31 Dec 2026, the owner), never the step the order opens on: what went to job
    // workers and what came back.
    ...(f.jobWork ? [{ key: 'jobwork', id: 'jobwork' as const, label: 'Job work', hint: 'Sent · back · QC · settled', done: finished, passed: true }] : []),
    {
      key: 'stages',
      id: 'stages',
      label: 'Stages & production',
      hint: 'Routing → cutting → stitching → QC',
      done: finished,
    },
    packed,
  ]
}

/** The step the order has reached, by its card (three cards share the Job work tab on a complete outsource). */
function currentStep(f: MoFlowFacts) {
  const steps = stepsOf(f)
  return steps.find((s) => !(s.passed ?? s.done)) ?? steps[steps.length - 1]
}

/** The step the order has reached: the tab to open on. */
export function currentMoTab(f: MoFlowFacts): MoTab {
  return currentStep(f).id
}

export function MoFlowStrip({
  facts,
  tab,
  onTab,
  onSetUpStages,
}: {
  facts: MoFlowFacts
  tab: MoTab
  onTab: (t: MoTab) => void
  /** Left out when this person may not load stages: the strip then points at the Stages tab. */
  onSetUpStages?: () => void
}) {
  const f = facts
  const steps = stepsOf(f)
  const nowKey = currentStep(f).key
  // The card showing as open: the one the order has reached when it is on this tab, else the tab's first.
  const openKey = steps.find((s) => s.id === tab && s.key === nowKey)?.key ?? steps.find((s) => s.id === tab)?.key
  const tabs = [...new Set(steps.map((s) => s.id))]
  const go = (t: MoTab, label: ReactNode) =>
    tab === t ? undefined : (
      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onTab(t)}>
        {label} <ArrowRight size={13} />
      </button>
    )

  let next: { text: string; action?: ReactNode }
  // Cancelled comes first: none of the steps below are asked of it any more.
  if (f.status === 'CLOSED') {
    next = { text: 'This order is cancelled: nothing more is issued, cut or packed on it. Undo cancel at the top puts it back; Delete removes it.' }
  } else if (f.orderClosed) {
    next = { text: 'Its sales order is closed and nothing was made on this order, so nothing more is asked or made: cancel it with "Cancel this MO" below.' }
  } else if (f.status === 'DRAFT') {
    next = {
      text: 'Check the colours and quantities, then press Release at the top.',
      action: go('order', 'Order'),
    }
  } else if (f.completeOutsource && f.jw && !isFinished(f)) {
    // Made by a job worker: what goes out, and what comes back, in turn.
    const jw = f.jw
    const who = jw.jobWorker ?? 'the job worker'
    const toJobWork = go('jobwork', 'Job work')
    if (!jw.requested && !f.materialsIssued) {
      next = {
        text: `Arrange the materials (requisition, or buy what is short), then send them to ${who} with Request Job Work Out on Job work. Part can go now and the rest later.`,
        action: go('materials', 'Materials'),
      }
    } else if (!jw.requested) {
      next = { text: `Send the materials to ${who}: press Request Job Work Out on Job work and tick what goes now. The rest can follow on more challans.`, action: toJobWork }
    } else if (!jw.approved) {
      next = { text: 'The Job Work Out request waits for the store’s approval on Inventory → Job Work Out.', action: toJobWork }
    } else if (!jw.sent) {
      next = { text: 'Approved: the store scans the materials and sends them on Job Work Out, in one lot or on several challans.', action: toJobWork }
    } else if (!f.stagesSetUp) {
      next = onSetUpStages
        ? {
            text: `With ${who}. Press "Set up stages" now, so the garments have our Final QC and Packing to come back into.`,
            action: (
              <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={onSetUpStages}>
                <Route size={13} /> Set up stages
              </button>
            ),
          }
        : { text: `With ${who}. Someone in production sets up the stages, so the garments have our Final QC and Packing to come back into.`, action: go('stages', 'Stages') }
    } else if (jw.due > 0 || jw.received <= 0) {
      next = {
        text: `With ${who}: ${jw.due > 0 ? `${jw.due} pcs` : 'the garments'} still to come back. Count them in with Receive garments on Job work; they wait at Incoming QC.`,
        action: toJobWork,
      }
    } else if (jw.atQc > 0) {
      next = { text: `${jw.atQc} pcs back from ${who} wait at Incoming QC: check them with Inspect on Job work.`, action: toJobWork }
    } else {
      next = {
        text: 'All back from the job worker. Final QC and packing on our floor.',
        action: (
          <Link href={`/production/floor${f.moNumber ? `?tab=cards&q=${encodeURIComponent(f.moNumber)}` : ''}`} className="btn-primary h-8 px-3 text-xs">
            Production Floor <ArrowRight size={13} />
          </Link>
        ),
      }
    }
  } else if (!f.materialsIssued) {
    next = {
      text: f.requisitionsRaised
        ? 'The store has to issue the materials asked for. Once issued, set up the stages.'
        : 'Ask the store for the fabric and trims: tick them on Materials and press "Raise requisitions".',
      action: go('materials', 'Materials'),
    }
  } else if (!f.stagesSetUp && !isFinished(f) && f.cutWithoutStages?.length) {
    // The server refuses stages for it (CUT_WITHOUT_ROUTE): its pieces have no bundles to move.
    next = { text: oldCutNote(f.cutWithoutStages, f.packed), action: go('stages', 'Cutting') }
  } else if (!f.stagesSetUp && !isFinished(f)) {
    next = onSetUpStages
      ? {
          text: allIssued(f)
            ? 'Press "Set up stages". It brings in this style’s routing — cutting, stitching, QC and the rest, with their lines and contractors.'
            : 'Press "Set up stages" to bring in this style’s routing. The rest of the materials can be asked for on the Materials tab.',
          action: (
            <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={onSetUpStages}>
              <Route size={13} /> Set up stages
            </button>
          ),
        }
      : { text: 'Its stages are not set up yet: someone in production loads them from the style’s routing on the Stages tab.', action: go('stages', 'Stages') }
  } else if (!isFinished(f)) {
    next = {
      text: f.cutStarted
        ? "Record each stage's work below, or on the Production Floor."
        : 'Start with cutting: Record on Cutting in Production Progress below (or on Production Floor), then each next stage in turn.',
      action: (
        <Link href={`/production/floor${f.moNumber ? `?tab=cards&q=${encodeURIComponent(f.moNumber)}` : ''}`} className="btn-primary h-8 px-3 text-xs">
          Production Floor <ArrowRight size={13} />
        </Link>
      ),
    }
  } else {
    next = {
      text: 'All pieces are packed. Send them from Sales → Delivery challan, then bill them.',
      action: (
        <Link href="/sales/challan" className="btn-secondary h-8 px-3 text-xs">
          Delivery challan <ArrowRight size={13} />
        </Link>
      ),
    }
  }

  // Left / right arrows move between the steps, as on any tab bar.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const i = tabs.indexOf(tab)
    const to = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
    onTab(to)
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${to}"]`)?.focus()
  }

  return (
    <div
      className="border-border shrink-0 border-b px-4 pb-3 pt-3"
      data-mo-flow
    >
      <div
        className={`grid grid-cols-2 gap-1.5 ${steps.length > 5 ? 'sm:grid-cols-4 lg:grid-cols-7' : steps.length > 4 ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}
        role="tablist"
        aria-label="Steps of this order"
        onKeyDown={onKey}
      >
        {steps.map((s, i) => {
          const open = s.key === openKey
          const here = s.key === nowKey && !s.done
          // Seven steps (a complete outsource) sit narrower: the name may take two lines rather than be cut short.
          const tight = steps.length > 5
          return (
            <button
              key={s.key}
              type="button"
              role="tab"
              data-tab={s.id}
              data-step={s.key}
              aria-selected={open}
              tabIndex={open ? 0 : -1}
              onClick={() => onTab(s.id)}
              title={`${s.label} · ${s.hint}`}
              className={`flex items-center rounded-lg border py-2 text-left transition-colors ${tight ? 'gap-2 px-2.5' : 'gap-2.5 px-3'} ${
                open ? 'border-primary bg-card ring-primary ring-1' : 'border-border bg-card hover:bg-secondary/60'
              }`}
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  s.done
                    ? 'bg-primary text-primary-foreground'
                    : here
                      ? 'border-primary text-primary border-2'
                      : 'bg-secondary text-muted-foreground'
                }`}
              >
                {s.done ? <Check size={14} /> : i + 1}
              </span>
              <span className="min-w-0">
                <span
                  className={`block font-semibold ${tight ? 'line-clamp-2 text-[13px] leading-tight' : 'truncate text-sm'} ${open ? 'text-primary' : 'text-foreground'}`}
                >
                  {s.label}
                </span>
                <span className="text-muted-foreground block truncate text-xs">
                  {here ? 'You are here' : s.done ? 'Done' : s.partly ? <span className="warn-text">{s.partly}</span> : s.hint}
                </span>
              </span>
            </button>
          )
        })}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <p className="text-foreground text-sm">
          <b>Next:</b> {next.text}
        </p>
        {next.action}
      </div>
    </div>
  )
}
