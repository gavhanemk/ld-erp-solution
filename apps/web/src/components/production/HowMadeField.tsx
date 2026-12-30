'use client'

import { useEffect, useRef, useState } from 'react'
import { Factory, Info, Lock } from 'lucide-react'
import { MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'
import { api, can } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { supplierFormFields } from '@/components/masters/supplierFormFields'

/**
 * How it's made, on the MO form (job work design Part 2, 30 Dec 2026, the owner): our factory, some processes
 * outside, or a complete outsource — separate from whose material it is. A new order starts from what its BOM's
 * costing says. For a complete outsource the one job worker and the ₹ per piece are asked here; the stages that go
 * out, and each one's job worker, are set in Set up stages, which opens with them filled in from this choice.
 */

export interface HowMade {
  /** Empty: not chosen (an order made before the choice): its stages say how it is made. */
  mode: MakeMode | null
  jobWorkerId: string
  rate: string
}

export const noHowMade: HowMade = { mode: null, jobWorkerId: '', rate: '' }

/** Job work rates are costs: asked and shown only to those who may see costs (Masters → costing). */
const seesCosts = () => can('masters.costing', 'view')

/**
 * What the save sends: nothing while not chosen, so an older order keeps following its stages. The rate is left out
 * for someone who may not see costs: the order keeps its own, or a new one takes the BOM's.
 */
export const howMadeBody = (h: HowMade) =>
  h.mode
    ? {
        makeMode: h.mode,
        outsourceJobWorkerId: h.mode === 'COMPLETE_OUTSOURCE' ? h.jobWorkerId || null : null,
        ...(seesCosts() ? { outsourceRate: h.mode === 'COMPLETE_OUTSOURCE' && h.rate !== '' ? Number(h.rate) : null } : {}),
      }
    : {}

interface Plan {
  mode: MakeMode | null
  jobWorkerId: string | null
  jobWorkerName: string | null
  rate: number | null
  rows: Array<{ operationId: string; process: string; jobWorkerName: string | null; rate: number | null }>
}
interface JobWorker {
  id: string
  name: string
  code?: string | null
  isJobWorker?: boolean
}

const MODES: MakeMode[] = ['IN_HOUSE', 'SOME_OUTSIDE', 'COMPLETE_OUTSOURCE']

export function HowMadeField({
  value,
  onChange,
  bomId,
  preset,
  fixed,
}: {
  value: HowMade
  onChange: (next: HowMade) => void
  /** The BOM of the order's first line, when known: a new order starts from its job work rows. Null on a saved order. */
  bomId?: string | null
  /** Opened from Job Work Out on a sales order: some processes outside unless the BOM says more. */
  preset?: MakeMode | null
  /** Something has gone out to a job worker on the order: why it stays as it is. */
  fixed?: string | null
}) {
  const [workers, setWorkers] = useState<JobWorker[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  // Picked by hand: the BOM no longer moves it.
  const touched = useRef(false)
  const live = useRef(value)
  live.current = value

  useEffect(() => {
    let alive = true
    fetchEveryPage<JobWorker>((p) => `/masters/suppliers?active=true&isJobWorker=true&limit=200&page=${p}`)
      .then((r) => alive && setWorkers([...r.rows].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // A new order: the BOM's plan, until the clerk picks.
  useEffect(() => {
    if (bomId === undefined) return
    if (!bomId) {
      setPlan(null)
      // No BOM, or one that says nothing of job work: not chosen, so the stages follow the routing as before.
      if (!touched.current && (live.current.mode ?? null) !== (preset ?? null)) onChange({ mode: preset ?? null, jobWorkerId: '', rate: '' })
      return
    }
    let alive = true
    api
      .get<{ data: Plan }>(`/production/orders/job-work-plan?bomId=${encodeURIComponent(bomId)}`)
      .then((r) => {
        if (!alive) return
        setPlan(r.data)
        if (touched.current) return
        const mode = r.data.mode && r.data.mode !== 'IN_HOUSE' ? r.data.mode : (preset ?? null)
        onChange({ mode, jobWorkerId: mode === 'COMPLETE_OUTSOURCE' ? (r.data.jobWorkerId ?? '') : '', rate: mode === 'COMPLETE_OUTSOURCE' && r.data.rate != null ? String(r.data.rate) : '' })
      })
      .catch(() => alive && setPlan(null))
    return () => {
      alive = false
    }
    // onChange is the form's setter; the plan is read again only when the BOM changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bomId, preset])

  const pick = (next: Partial<HowMade>) => {
    touched.current = true
    onChange({ ...value, ...next })
  }
  const fromBom =
    plan && plan.mode === 'COMPLETE_OUTSOURCE'
      ? `The BOM sends it out whole${plan.jobWorkerName ? ` to ${plan.jobWorkerName}` : ''}${plan.rate != null ? ` at ₹${plan.rate}/pc` : ''}.`
      : plan && plan.mode === 'SOME_OUTSIDE'
        ? `The BOM sends out ${plan.rows.map((r) => `${r.process}${r.jobWorkerName ? ` (${r.jobWorkerName})` : ''}`).join(', ')}.`
        : plan
          ? 'The BOM has no job work.'
          : null

  if (fixed) {
    return (
      <div className="form-input flex h-auto min-h-9 items-center gap-2 py-1.5" title={fixed}>
        <Lock size={13} className="text-muted-foreground shrink-0" />
        <span className="text-foreground text-sm font-medium">{value.mode ? MAKE_MODE_LABEL[value.mode] : 'From its stages'}</span>
        <span className="text-muted-foreground truncate text-xs">{fixed}</span>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="border-border bg-secondary inline-flex flex-wrap rounded-lg border p-0.5 text-sm" role="radiogroup" aria-label="How it's made">
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={value.mode === m}
            onClick={() => pick({ mode: m })}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 ${value.mode === m ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {MAKE_MODE_LABEL[m]}
          </button>
        ))}
      </div>
      {value.mode === 'COMPLETE_OUTSOURCE' && (
        <div className="flex flex-wrap items-center gap-2">
          <SmartSelect
            className="form-input h-9 min-w-[14rem] text-sm"
            value={value.jobWorkerId}
            onChange={(e) => pick({ jobWorkerId: e.target.value })}
            aria-label="Job worker for the complete outsource"
            createNoun="job worker"
            onCreate={can('masters', 'create') ? (typed) => setAdding(typed) : undefined}
          >
            <option value="">Job worker — not chosen yet</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SmartSelect>
          {seesCosts() ? (
            <>
              <StepInput decimals className="form-input h-9 w-28 text-right text-sm tabular-nums" value={value.rate} placeholder="₹ / pc" onValueChange={(x) => pick({ rate: x })} aria-label="Rate for one piece, complete outsource" />
              <span className="text-muted-foreground text-xs">₹ per piece · our Final QC and Packing stay with us</span>
            </>
          ) : (
            <span className="text-muted-foreground text-xs">The rate is the BOM&apos;s · our Final QC and Packing stay with us</span>
          )}
        </div>
      )}
      <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
        {value.mode === 'SOME_OUTSIDE' || value.mode === 'COMPLETE_OUTSOURCE' ? <Info size={12} className="mt-0.5 shrink-0" /> : <Factory size={12} className="mt-0.5 shrink-0" />}
        <span>
          {value.mode === 'SOME_OUTSIDE'
            ? 'The stages done outside, and each one’s job worker, are picked in Set up stages — filled in from the BOM.'
            : value.mode === 'COMPLETE_OUTSOURCE'
              ? 'Every production stage goes to this job worker; Set up stages shows which.'
              : value.mode === 'IN_HOUSE'
                ? 'Every stage on our own floor.'
                : 'Not chosen on this order: its stages say how it is made.'}
          {fromBom && <span className="ml-1">{fromBom}</span>}
        </span>
      </p>
      {adding !== null && (
        <MasterFormDialog<JobWorker & Record<string, unknown>>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            if (!row.isJobWorker) return
            setWorkers((list) => [...list.filter((w) => w.id !== row.id), { id: row.id, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
            pick({ jobWorkerId: row.id })
          }}
          resource="suppliers"
          fields={supplierFormFields}
          initialValues={{ ...(adding.trim() ? { name: adding.trim() } : {}), isJobWorker: true, category: 'SERVICE', isActive: true }}
          title="Job worker"
          columns={4}
          wide
        />
      )}
    </div>
  )
}
