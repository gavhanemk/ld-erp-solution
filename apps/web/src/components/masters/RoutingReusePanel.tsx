'use client'

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { X, Loader2 } from 'lucide-react'
import { RoutingCopyDialog, type RoutingCopyPlan } from './RoutingCopyDialog'
import { compareRoutings, type ComparableRouting } from '@ld-erp/shared'
import { api } from '@/lib/api'
import type { Routing, RoutingStep } from './RoutingFormDialog'

type Comparison = ReturnType<typeof compareRoutings>
type Match = { routing: Routing; comparison: Comparison | null; kind: string }
export interface RoutingReuseHandle {
  /** Opens the list of routings to start from: the form's own "Create from Existing Routing" button (8 Dec 2026). */
  browse: () => void
  checkBeforeSave: (proceed: () => void) => Promise<void>
}
interface Props {
  current: ComparableRouting & {
    steps: RoutingStep[]
    style?: { code: string; name: string }
    fabric?: { code: string; name: string }
  }
  revision: string
  excludeId?: string
  source: Routing | null
  editing: boolean
  disabled: boolean
  allowCopy: boolean
  /** What copying a routing would do to this one, and the copy: the form's own (smart copy, 22 Dec 2026). */
  planCopy: (routing: Routing) => Promise<RoutingCopyPlan>
  /** The routing being made, for the window: who it is for, and its garment type. */
  target: { label: string | null; garment: string | null }
}
/** How like this one a routing found on save is, in words. */
const likeness = (m: Match) =>
  m.kind === 'EXACT'
    ? 'exactly the same steps'
    : m.kind === 'SIMILAR'
      ? 'the same processes, set up differently'
      : m.kind === 'PARTIAL' && m.comparison
        ? `${m.comparison.matched} of ${m.comparison.total} steps the same`
        : m.routing.style
          ? `for ${m.routing.style.code}`
          : m.routing.category
            ? `for every ${m.routing.category} style`
            : 'for any style'

/*
 * Starting a routing from an existing one (22 Dec 2026, the owner: "Use Existing, Steps & Details and Compare are
 * confusing"). The form's "Create from Existing Routing" opens one window: routings on the left, the one picked in
 * full on the right, with what copying it would do to this routing. Saving still asks first when a routing like
 * this one exists, and those matches open the same window, so nothing is copied without being seen.
 */
export const RoutingReusePanel = forwardRef<RoutingReuseHandle, Props>(function RoutingReusePanel(
  { current, revision, excludeId, editing, disabled, allowCopy, planCopy, target },
  ref
) {
  const panel = useRef<HTMLElement>(null)
  /** The window, and the routing it opens on (a match), or none (the list). */
  const [browse, setBrowse] = useState<{ open: boolean; id: string | null }>({ open: false, id: null })
  const [matches, setMatches] = useState<Match[]>([])
  const [dismissed, setDismissed] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const pending = useRef<(() => void) | null>(null)
  const reviewed = useRef('')
  const suggestionKey = useRef('')
  const body = {
    styleId: current.styleId,
    category: current.category,
    fabricItemId: current.fabricItemId,
    steps: current.steps
      .filter((s) => s.operationId && s.departmentId)
      .map((s) => ({
        ...s,
        workstationId: s.workstationId || null,
        contractorId: s.contractorId || null,
      })),
    excludeId,
  }
  const fingerprint = JSON.stringify(body)
  const saveFingerprint = fingerprint + revision
  const latest = useRef(saveFingerprint)
  latest.current = saveFingerprint
  const fetchMatches = () =>
    api.post<{ data: Match[] }>('/masters/routings/similar', body).then((r) => r.data)
  useEffect(() => {
    pending.current = null
  }, [saveFingerprint])
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      void fetchMatches()
        .then((rows) => {
          if (!live) return
          setMatches(rows)
          const key = rows.map((m) => `${m.routing.id}:${m.kind}`).join('|')
          if (key !== suggestionKey.current) {
            setDismissed(false)
            suggestionKey.current = key
          }
        })
        .catch(() => {})
    }, 650)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [fingerprint]) // eslint-disable-line react-hooks/exhaustive-deps
  useImperativeHandle(ref, () => ({
    browse: () => setBrowse({ open: true, id: null }),
    checkBeforeSave: async (proceed) => {
      if (inFlight.current) return
      if (reviewed.current === saveFingerprint) {
        proceed()
        return
      }
      inFlight.current = true
      setChecking(true)
      try {
        const data = await fetchMatches()
        if (latest.current !== saveFingerprint) return
        if (!data.length) {
          reviewed.current = saveFingerprint
          proceed()
          return
        }
        setMatches(data)
        setDismissed(false)
        pending.current = proceed
        panel.current?.parentElement?.scrollTo({ top: 0, behavior: 'smooth' })
      } catch {
        if (latest.current !== saveFingerprint) return
        setError('Similarity check is unavailable. Retry saving or continue with your routing.')
        setDismissed(false)
        pending.current = proceed
        panel.current?.parentElement?.scrollTo({ top: 0, behavior: 'smooth' })
      } finally {
        inFlight.current = false
        setChecking(false)
      }
    },
  }))
  const continueNew = () => {
    setBrowse({ open: false, id: null })
    reviewed.current = saveFingerprint
    setDismissed(true)
    setError('')
    const proceed = pending.current
    pending.current = null
    proceed?.()
  }
  // The copy, then the window closed and the suggestions put away: what was copied is now this routing's.
  const plan = async (r: Routing): Promise<RoutingCopyPlan> => {
    const p = await planCopy(r)
    return {
      ...p,
      apply: () => {
        p.apply()
        pending.current = null
        reviewed.current = ''
        setBrowse({ open: false, id: null })
        setDismissed(true)
        setError('')
      },
    }
  }
  return (
    <section ref={panel} className="space-y-2">
      {checking && (
        <p role="status" className="text-muted-foreground flex items-center gap-2 px-1 text-xs">
          <Loader2 size={13} className="animate-spin" />
          Checking existing routings…
        </p>
      )}
      {!dismissed && (matches.length > 0 || error) && (
        <div role="status" className="border-primary/20 bg-primary/5 space-y-2 rounded-lg border p-3">
          <div className="flex justify-between gap-2">
            <p className="text-sm font-semibold">
              {error || (matches.some((m) => m.kind !== 'SUGGESTED') ? 'A routing like this one exists already' : 'Routings you could start from')}
            </p>
            <button
              type="button"
              className="text-muted-foreground p-1"
              aria-label="Dismiss routing suggestions"
              onClick={() => {
                pending.current = null
                setDismissed(true)
              }}
            >
              <X size={14} />
            </button>
          </div>
          {matches.slice(0, 3).map((m) => (
            <div key={m.routing.id} className="border-border/50 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <div className="min-w-0 text-[13px]">
                <p className="truncate font-medium">{m.routing.name}</p>
                <p className="text-muted-foreground">
                  {m.routing.code} · v{m.routing.version} · {likeness(m)}
                </p>
              </div>
              <button type="button" className="btn-secondary h-8 text-xs" disabled={disabled || checking || !allowCopy} onClick={() => setBrowse({ open: true, id: m.routing.id })}>
                See it and copy
              </button>
            </div>
          ))}
          <button type="button" className="btn-ghost h-8 text-xs" disabled={disabled || checking} onClick={continueNew}>
            {editing ? 'Carry on with my changes' : 'Carry on with my own routing'}
          </button>
        </div>
      )}
      {browse.open && (
        <RoutingCopyDialog target={target} initialId={browse.id} excludeId={editing ? (excludeId ?? null) : null} plan={plan} onClose={() => setBrowse({ open: false, id: null })} />
      )}
    </section>
  )
})
