'use client'

import { useMemo, useState } from 'react'
import { Boxes, Droplets, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { allScanned, BundleQtyTable, capturedNow, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { ContractorField } from './FloorPicks'
import { bundleRows } from './useFlow'
import { newClientKey, pcs, type Flow, type FlowStep } from './types'

/**
 * Start a wash lot (docs/16 R25): the bundles in hand at the washing step,
 * scanned or ticked, all of one order, each going in whole. Nothing moves:
 * the lot says which bundles were washed together, and each keeps its own
 * sticker (owner, 12 Dec 2026). At a wash unit, the bundles it holds.
 */
export function StartWashLotDialog({ flow, step, onClose, onSaved }: { flow: Flow; step: FlowStep; onClose: () => void; onSaved: (message: string, lotId: string) => void }) {
  // Where the bundles are washed: on our floor, or at a unit holding some of them.
  const units = useMemo(() => {
    const at = new Map<string, string>()
    for (const b of flow.bundles) for (const p of b.places) if (p.stepId === step.id && p.bucket === 'WIP' && p.vendorId && p.qty > 0) at.set(p.vendorId, flow.jobWorkOrders.find((j) => j.vendor.id === p.vendorId)?.vendor.name ?? 'A wash unit')
    return [...at.entries()].map(([id, name]) => ({ id, name }))
  }, [flow, step.id])
  const [where, setWhere] = useState<string>(step.execution === 'OUTSOURCED' && units.length ? units[0].id : '')
  // Bundles already in a lot not yet closed go into no other.
  const inLot = useMemo(() => new Set((flow.washLots ?? []).filter((l) => l.status === 'OPEN' || l.status === 'WASHED').flatMap((l) => l.bundles.map((b) => b.code))), [flow])
  const rows = useMemo(() => bundleRows(flow.bundles, { stepId: step.id, bucket: 'WIP', vendorId: where || null }).filter((r) => !inLot.has(r.code)), [flow, step.id, where, inLot])
  const columns = [{ key: 'in', label: 'Into the lot' }]
  const [values, setValues] = useState<QtyValues>({})
  const [recipe, setRecipe] = useState('')
  const [notes, setNotes] = useState('')
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)

  const chosen = rows.filter((r) => (Number(values[r.id]?.in) || 0) > 0)
  const partly = chosen.find((r) => Number(values[r.id]?.in) !== r.available)
  const pieces = chosen.reduce((s, r) => s + r.available, 0)
  const blocker = !chosen.length ? 'Scan or tick the bundles going into the wash.' : partly ? `${partly.code} goes into the wash whole: ${pcs(partly.available)}.` : null

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/orders/${flow.mo.id}/wash-lots`, {
        stepId: step.id,
        bundleIds: chosen.map((r) => r.id),
        recipe: recipe.trim() || null,
        notes: notes.trim() || null,
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(chosen.map((r) => ({ bundleId: r.id })), scanned),
        addedHow: addedHowFor(chosen.map((r) => r.id), added.how),
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Wash lot started.', res.data.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the wash lot.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={Droplets}
      title={`Start a wash lot at ${step.name}`}
      subtitle={`${flow.mo.moNumber} · the bundles washed together, each keeping its own sticker`}
      width="max-w-3xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Droplets size={15} />} Start lot{pieces ? ` · ${pcs(pieces)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : `${pcs(pieces)} into the wash.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Droplets} title="The lot">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          {(units.length > 0 || step.execution === 'OUTSOURCED') && (
            <label className="block">
              <span className="form-label">Washed at</span>
              <SmartSelect className="form-input" value={where} onChange={(e) => (setWhere(e.target.value), setValues({}))} aria-label="Washed at">
                {step.execution !== 'OUTSOURCED' && <option value="">Our floor</option>}
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </SmartSelect>
            </label>
          )}
          <ContractorField operationId={step.operationId} planned={step.contractor} value={contractorId} onChange={setContractorId} />
          <label className="block">
            <span className="form-label">Recipe</span>
            <input className="form-input" value={recipe} maxLength={120} placeholder="Enzyme, 40°" onChange={(e) => setRecipe(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
      </Section>
      <Section icon={Boxes} title={`Bundles in hand at ${step.name}`}>
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Available pcs"
          fill={{ label: 'All of them', column: 'in' }}
          empty={`No bundle is in hand at ${step.name}${where ? ' with that unit' : ''} outside a lot. Receive what was sent here first.`}
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this wash lot', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: step.name }}
        />
      </Section>
    </FormFrame>
  )
}
