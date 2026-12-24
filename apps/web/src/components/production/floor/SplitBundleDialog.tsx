'use client'

import { useMemo, useState } from 'react'
import { Loader2, Scissors } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { capturedNow } from './BundleQtyTable'
import { newClientKey, pcs, type Flow, type FlowStep } from './types'

/**
 * Part of a bundle goes ahead (docs/16 R24, E21): a production manager splits
 * it where its pieces lie, in hand or done at this step. The pieces going
 * ahead get a new bundle numbered on from the order's last, made from this
 * one; both stickers open to print after the save.
 */
export function SplitBundleDialog({ flow, step, onClose, onSaved }: { flow: Flow; step: FlowStep; onClose: () => void; onSaved: (message: string, ids: string[]) => void }) {
  // Each bundle and place it can be split at: in hand or done here, on our floor or with a unit.
  const options = useMemo(
    () =>
      flow.bundles.flatMap((b) =>
        b.places
          .filter((p) => p.stepId === step.id && (p.bucket === 'WIP' || p.bucket === 'DONE') && !p.reworkStepId && p.qty > 1)
          .map((p) => ({ key: `${b.id}|${p.bucket}|${p.vendorId ?? ''}`, bundleId: b.id, code: b.code, bucket: p.bucket as 'WIP' | 'DONE', vendorId: p.vendorId, qty: p.qty })),
      ),
    [flow, step.id],
  )
  const [key, setKey] = useState(options[0]?.key ?? '')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  const pick = options.find((o) => o.key === key)
  const q = Number(qty) || 0
  const blocker = !pick
    ? `No bundle here has pieces to split: a bundle is split where it lies, in hand or done at ${step.name}.`
    : q <= 0
      ? 'Say how many pieces go ahead.'
      : q >= pick.qty
        ? `${pick.code} has ${pcs(pick.qty)} ${pick.bucket === 'WIP' ? 'in hand' : 'done'} here: fewer go ahead, or send it on whole.`
        : reason.trim().length < 5
          ? 'Say why part of it goes ahead.'
          : null

  const save = async () => {
    if (blocker || !pick) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/bundles/${pick.bundleId}/split`, {
        stepId: step.id,
        bucket: pick.bucket,
        vendorId: pick.vendorId,
        qty: q,
        reason: reason.trim(),
        clientKey,
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Split.', [res.data.id, pick.bundleId])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not split the bundle.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Scissors}
      title={`Split a bundle at ${step.name}`}
      subtitle={`${flow.mo.moNumber} · part of a bundle goes ahead; a production manager's decision`}
      width="max-w-2xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Scissors size={15} />} Split{q ? ` · ${pcs(q)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : `${pcs(q)} go ahead as a new bundle; ${pcs((pick?.qty ?? 0) - q)} stay in ${pick?.code}.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Scissors} title="What goes ahead">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
          <label className="block sm:col-span-2">
            <span className="form-label">Bundle</span>
            <SmartSelect className="form-input" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Bundle">
              {options.map((o) => (
                <option key={o.key} value={o.key} data-sub={`${pcs(o.qty)} ${o.bucket === 'WIP' ? 'in hand' : 'done'}${o.vendorId ? ' at the unit' : ''}`}>
                  {o.code}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block">
            <span className="form-label">Pieces going ahead</span>
            <StepInput className="form-input" value={qty} onValueChange={setQty} max={Math.max(0, (pick?.qty ?? 1) - 1)} aria-label="Pieces going ahead" />
          </label>
          <label className="block sm:col-span-3">
            <span className="form-label">Why</span>
            <input className="form-input" value={reason} maxLength={500} placeholder="Four go ahead for the buyer's sample" onChange={(e) => setReason(e.target.value)} />
          </label>
        </div>
      </Section>
    </FormFrame>
  )
}
