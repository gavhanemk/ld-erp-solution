'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'

/*
 * Two picks the floor windows share (docs/16 Phase 3): who did the work, from
 * the Contractors master (R37), and why pieces are damaged, rejected, short or
 * written off, from Masters → Loss Reasons (§4.4).
 */

/**
 * The contractor who did it (R37). Picked, the work is recorded as theirs. Left
 * as it is, nobody is named: the routing's contractor is recorded and marked
 * "planned, not confirmed" — so nothing is confirmed that nobody looked at.
 */
export function ContractorField({
  operationId,
  stepId,
  planned: given,
  value,
  onChange,
  label = 'Contractor',
  ariaLabel = 'Contractor',
}: {
  operationId?: string | null
  /** Instead of operationId: the step, whose routing contractor is then read too. */
  stepId?: string | null
  /** The routing's contractor for the step, if it names one. */
  planned?: { id: string; name: string } | null
  value: string
  onChange: (contractorId: string) => void
  label?: string
  ariaLabel?: string
}) {
  const [list, setList] = useState<Array<{ id: string; name: string }>>([])
  const [read, setRead] = useState<{ id: string; name: string } | null>(null)
  const planned = given ?? read
  useEffect(() => {
    const q = operationId ? `operationId=${encodeURIComponent(operationId)}` : stepId ? `stepId=${encodeURIComponent(stepId)}` : null
    if (!q) return
    let alive = true
    api
      .get<{ data: Array<{ id: string; name: string }>; planned?: { id: string; name: string } | null }>(`/production/contractors?${q}`)
      .then((r) => {
        if (!alive) return
        setList(r.data)
        setRead(r.planned ?? null)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [operationId, stepId])
  const options = planned && !list.some((c) => c.id === planned.id) ? [planned, ...list] : list
  return (
    <label className="block">
      <span className="form-label">{label}</span>
      <SmartSelect className="form-input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel}>
        <option value="">{planned ? `Not said (routing: ${planned.name}, not confirmed)` : 'Not said'}</option>
        {options.map((c) => (
          <option key={c.id} value={c.id} data-sub={c.id === planned?.id ? 'On the routing' : 'Contractors master'}>
            {c.name}
          </option>
        ))}
      </SmartSelect>
    </label>
  )
}

export interface LossReasons {
  reasons: Array<{ id: string; name: string }>
  /** The master has reasons for pieces: every damaged, rejected or written-off lot names one. */
  required: boolean
}

/** The loss reasons for pieces, and whether a save must name one. */
export function useLossReasons(): LossReasons {
  const [out, setOut] = useState<LossReasons>({ reasons: [], required: false })
  useEffect(() => {
    let alive = true
    api
      .get<{ data: Array<{ id: string; name: string }>; required: boolean }>('/production/loss-reasons')
      .then((r) => alive && setOut({ reasons: r.data, required: r.required }))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  return out
}

/** One lot's reason: a small pick beside its pieces. */
export function ReasonPick({
  reasons,
  value,
  onChange,
  label,
  missing = false,
}: {
  reasons: LossReasons['reasons']
  value: string
  onChange: (id: string) => void
  /** Read out for the pick: "B004 damaged: why". */
  label: string
  /** Marked when a reason is needed and none is picked. */
  missing?: boolean
}) {
  return (
    <SmartSelect className={`form-input h-8 text-xs ${missing ? 'border-destructive/60' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">Why…</option>
      {reasons.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </SmartSelect>
  )
}
