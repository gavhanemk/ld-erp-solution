'use client'
import { useMemo, useState } from 'react'
import { initialsOf } from '@/components/layout/ProfileMenu'
import { cn, formatDate } from '@/lib/utils'
import {
  ACTIVITY_STEP_LABEL,
  REQUEST_FIELD_LABEL,
  requestFieldValue,
  activityBy,
  activityDays,
  activityPeople,
  activityStep,
  eventLabel,
  eventNote,
  filterActivity,
  isMilestone,
  type ActivityStep,
} from './samplingFlow'
import type { Lookups, SampleEvent, SampleRequest } from './types'

/** Each step's colour: its dot on the line and its tag, as one key reads them. */
const STEP_STYLE: Record<ActivityStep, { dot: string; tag: string }> = {
  request: { dot: 'bg-teal-500', tag: 'badge-info' },
  materials: { dot: 'bg-amber-500', tag: 'badge-warning' },
  making: { dot: 'bg-purple-500', tag: 'badge-purple' },
  buyer: { dot: 'bg-emerald-500', tag: 'badge-success' },
  whole: { dot: 'bg-slate-400', tag: 'badge-neutral' },
}
const STEP_ORDER: ActivityStep[] = ['request', 'materials', 'making', 'buyer', 'whole']

const entries = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`

/**
 * The Activity tab (LD-578, owner 25 Dec 2026: "who did what and when"): the
 * request's history as a timeline, a day at a time, each entry with its time,
 * who did it and the step it belongs to, narrowed by step or person.
 */
export function SampleActivity({
  request,
  lookups,
  sizeRunName,
}: {
  request: SampleRequest
  lookups: Lookups
  sizeRunName: (id: string) => string
}) {
  const [step, setStep] = useState<ActivityStep | ''>('')
  const [person, setPerson] = useState('')
  const all = request.events
  const people = useMemo(() => activityPeople(all), [all])
  const counts = useMemo(() => {
    const n = {} as Record<ActivityStep, number>
    for (const e of filterActivity(all, { person: person || undefined })) {
      const s = activityStep(e.action)
      n[s] = (n[s] ?? 0) + 1
    }
    return n
  }, [all, person])
  const shown = filterActivity(all, { step: step || undefined, person: person || undefined })
  const days = activityDays(shown)
  const filtered = shown.length !== all.length
  const severalRounds = request.rounds.length > 1

  return (
    <div className="space-y-4">
      {request.cancelledAt && (
        <p role="status" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
          <span className="font-semibold">Cancelled on {formatDate(request.cancelledAt)}</span>
          {request.cancelReason ? ` · ${request.cancelReason}` : ''}
        </p>
      )}
      {all.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Show a step" className="flex flex-wrap gap-1.5">
            <StepChip active={!step} onClick={() => setStep('')} label="All steps" count={filterActivity(all, { person: person || undefined }).length} />
            {STEP_ORDER.filter((s) => counts[s]).map((s) => (
              <StepChip
                key={s}
                active={step === s}
                onClick={() => setStep(step === s ? '' : s)}
                label={ACTIVITY_STEP_LABEL[s]}
                count={counts[s]}
                dot={STEP_STYLE[s].dot}
              />
            ))}
          </div>
          {people.length > 1 && (
            <select
              aria-label="Show a person"
              className="form-input h-8 w-auto py-0 text-xs"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
            >
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          <span className="text-muted-foreground ml-auto text-xs">
            {filtered ? `${shown.length} of ${entries(all.length)}` : entries(all.length)}
            {filtered && (
              <button
                type="button"
                className="text-primary ml-2 font-medium hover:underline"
                onClick={() => (setStep(''), setPerson(''))}
              >
                Show everything
              </button>
            )}
          </span>
        </div>
      )}
      {!all.length && <p className="glass-card text-muted-foreground p-4 text-sm">Nothing recorded on this request yet.</p>}
      {all.length > 0 && !shown.length && (
        <p className="glass-card text-muted-foreground p-4 text-sm">Nothing matches these filters.</p>
      )}
      {days.map((day) => (
        <section key={day.key} aria-label={day.label} className="glass-card p-4">
          <h3 className="text-muted-foreground mb-4 flex items-baseline justify-between gap-3 text-xs font-semibold uppercase tracking-wide">
            <span>{day.label}</span>
            {/* One day's count is the bar's count already. */}
            {days.length > 1 && (
              <span className="font-normal normal-case tracking-normal">{entries(day.entries.length)}</span>
            )}
          </h3>
          <ol>
            {day.entries.map(({ event: e, time }, i) => (
              <ActivityEntry
                key={e.id}
                event={e}
                time={time}
                last={i === day.entries.length - 1}
                round={severalRounds ? request.rounds.find((r) => r.id === e.detail.roundId)?.revision : undefined}
                note={eventNote(e, request.rounds, sizeRunName)}
                lookups={lookups}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

function StepChip({
  active,
  onClick,
  label,
  count,
  dot,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
  dot?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
        active
          ? 'border-primary bg-primary/10 text-primary'
          : 'border-border text-muted-foreground hover:text-foreground'
      )}
    >
      {dot && <span aria-hidden className={cn('h-2 w-2 rounded-full', dot)} />}
      {label}
      <span className="opacity-70">{count}</span>
    </button>
  )
}

function ActivityEntry({
  event: e,
  time,
  last,
  round,
  note,
  lookups,
}: {
  event: SampleEvent
  time: string
  last: boolean
  round?: number
  note: string | null
  lookups: Lookups
}) {
  const step = activityStep(e.action)
  const milestone = isMilestone(e.action)
  const by = activityBy(e)
  const data = e.detail.data
  const changes =
    e.action === 'UPDATE_REQUEST'
      ? Object.entries(data?.after ?? {}).filter(([key, value]) => (value || null) !== (data?.before?.[key] || null))
      : []
  return (
    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <time
        dateTime={e.createdAt}
        title={new Date(e.createdAt).toLocaleString('en-IN')}
        className="text-muted-foreground pt-0.5 text-right text-xs tabular-nums"
      >
        {time}
      </time>
      <div className={cn('border-border relative border-l pl-5', last ? 'pb-1' : 'pb-4')}>
        <span
          aria-hidden
          className={cn(
            'border-card absolute rounded-full border-2',
            milestone ? '-left-[8px] top-0.5 h-[15px] w-[15px]' : '-left-[6px] top-1 h-[11px] w-[11px] opacity-80',
            STEP_STYLE[step].dot
          )}
        />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className={cn('text-foreground text-sm', milestone ? 'font-semibold' : 'font-medium')}>
            {eventLabel(e.action, data)}
          </p>
          <span className={STEP_STYLE[step].tag}>{ACTIVITY_STEP_LABEL[step]}</span>
          {round !== undefined && <span className="badge-neutral">Round {round}</span>}
        </div>
        <p className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
          <span
            aria-hidden
            className="bg-primary/15 text-primary grid h-5 w-5 shrink-0 place-items-center rounded-full text-[9px] font-semibold"
          >
            {initialsOf(by)}
          </span>
          <span className="text-foreground/80 font-medium">{by}</span>
        </p>
        {note && <p className="text-muted-foreground mt-1 text-sm">{note}</p>}
        {e.action === 'UPDATE_REQUEST' && (data?.reason || changes.length > 0) && (
          <div className="bg-muted/40 mt-2 space-y-1 rounded-lg px-3 py-2 text-xs">
            {typeof data?.reason === 'string' && data.reason && (
              <p className="text-foreground/80">Reason: {data.reason}</p>
            )}
            {changes.map(([key, value]) => (
              <p key={key} className="text-muted-foreground">
                <span className="text-foreground/80 font-medium">{REQUEST_FIELD_LABEL[key] ?? key}:</span>{' '}
                {requestFieldValue(key, data?.before?.[key], lookups)} → {requestFieldValue(key, value, lookups)}
              </p>
            ))}
          </div>
        )}
      </div>
    </li>
  )
}
