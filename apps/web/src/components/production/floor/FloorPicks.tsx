'use client'

import { useEffect, useState } from 'react'
import { api, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { contractorFormFields } from '@/components/masters/contractorFormFields'

/*
 * Two picks the floor windows share (docs/16 Phase 3): who did the work, from
 * the Contractors master (R37), and why pieces are damaged, rejected, short or
 * written off, from Masters → Loss Reasons (§4.4).
 */

/**
 * The contractor who did it (R37). Picked, the work is recorded as theirs. Left
 * as it is, nobody is named: the routing's contractor is recorded and marked
 * "planned, not confirmed" — so nothing is confirmed that nobody looked at.
 *
 * The process's own contractors come first, then every other contractor in use,
 * and someone new can be added from the box, the process already ticked (24 Dec
 * 2026, the owner: "pick another contractor name responsible for fusing").
 */
export function ContractorField({
  operationId,
  stepId,
  planned: given,
  value,
  onChange,
  label = 'Contractor',
  ariaLabel = 'Contractor',
  required = false,
  invalid = false,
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
  /** It must be picked: a red star beside its name. */
  required?: boolean
  /** Send was pressed with it empty: a red edge. */
  invalid?: boolean
}) {
  type Person = { id: string; name: string }
  const [list, setList] = useState<Person[]>([])
  const [others, setOthers] = useState<Person[]>([])
  const [process, setProcess] = useState<{ id: string | null; name: string | null }>({ id: operationId ?? null, name: null })
  const [read, setRead] = useState<Person | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const planned = given ?? read
  useEffect(() => {
    const q = operationId ? `operationId=${encodeURIComponent(operationId)}` : stepId ? `stepId=${encodeURIComponent(stepId)}` : null
    if (!q) return
    let alive = true
    api
      .get<{ data: Person[]; others?: Person[]; operationId?: string; process?: string | null; planned?: Person | null }>(`/production/contractors?${q}`)
      .then((r) => {
        if (!alive) return
        setList(r.data)
        setOthers(r.others ?? [])
        setProcess({ id: r.operationId ?? operationId ?? null, name: r.process ?? null })
        setRead(r.planned ?? null)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [operationId, stepId])
  const own = planned && !list.some((c) => c.id === planned.id) && !others.some((c) => c.id === planned.id) ? [planned, ...list] : list
  const rest = others.filter((c) => !own.some((o) => o.id === c.id))
  const doesIt = process.name ? `Does ${process.name}` : 'Does this process'
  const option = (c: Person, sub: string) => (
    <option key={c.id} value={c.id} data-sub={c.id === planned?.id ? 'On the routing' : sub}>
      {c.name}
    </option>
  )
  return (
    <>
      <label className="block">
        <span className="form-label">
          {label}
          {required && <span className="text-red-400"> *</span>}
        </span>
        <SmartSelect
          className={`form-input ${invalid ? 'border-red-500' : ''}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          createNoun="contractor"
          onCreate={can('masters', 'create') ? (typed) => setAdding(typed) : undefined}
        >
          <option value="">{planned ? `Select (routing: ${planned.name}, not confirmed)` : 'Select'}</option>
          {own.length > 0 && rest.length > 0 ? (
            <>
              <optgroup label={process.name ? `Do ${process.name}` : 'Do this process'}>{own.map((c) => option(c, doesIt))}</optgroup>
              <optgroup label="Other contractors">{rest.map((c) => option(c, process.name ? `Not marked for ${process.name} in Masters` : 'Contractors master'))}</optgroup>
            </>
          ) : (
            [...own.map((c) => option(c, doesIt)), ...rest.map((c) => option(c, process.name ? `Not marked for ${process.name} in Masters` : 'Contractors master'))]
          )}
        </SmartSelect>
      </label>
      {/* Outside the label, so a click in the form does not reach the box behind it. */}
      {adding !== null && (
        <MasterFormDialog<Person & Record<string, unknown>>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setList((l) => [...l, { id: row.id, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
            onChange(row.id)
            setAdding(null)
          }}
          resource="contractors"
          fields={contractorFormFields}
          initialValues={{ ...(adding.trim() ? { name: adding.trim() } : {}), operationIds: process.id ? [process.id] : [], isActive: true }}
          title="Contractor"
          columns={3}
          sheet
        />
      )}
    </>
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
