'use client'

import { useEffect, useState } from 'react'
import { ArrowRightLeft, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { EmployeeField } from './floor/EmployeeField'

/*
 * An item's process changed on one order (26 Dec 2026, the owner): before saving it says what moves — "Move 1,080
 * buttons from Stitching to Kaj Button" — with the quantity lowerable to what was really handed over (the rest stays,
 * to be returned to the store), the part not yet issued moving to the new department's requisition, a reason and who
 * gave and received it, and "Also update the BOM for future orders". Refusals (held by an outside unit, being bought,
 * work already recorded for someone without production approval) are said, and Save stays on.
 */

interface Preview {
  mo: { moNumber: string }
  item: { name: string; unit: string }
  from: { id: string; name: string } | null
  to: { name: string; process: string; onRoute: boolean }
  same: boolean
  available: number
  open: number
  usedAtOld: number
  heldOutside: string | null
  onPurchase: string | null
  needsManager: boolean
  mayApprove: boolean
  lines: Array<{ mrNumber: string; open: number }>
}

const n = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function MaterialProcessDialog({
  moId,
  itemId,
  bomDepartmentId,
  operationId,
  onClose,
  onSaved,
}: {
  moId: string
  itemId: string
  bomDepartmentId: string
  operationId: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [p, setP] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [givenById, setGivenById] = useState('')
  const [receivedById, setReceivedById] = useState('')
  const [alsoBom, setAlsoBom] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const qs = new URLSearchParams({ itemId, bomDepartmentId, operationId })
    api
      .get<{ data: Preview }>(`/production/orders/${moId}/materials/process-preview?${qs}`)
      .then((r) => {
        setP(r.data)
        setQty(String(r.data.available))
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not work out what would move.'))
  }, [moId, itemId, bomDepartmentId, operationId])

  const handover = Number(qty) || 0
  const moving = !!p && !p.same && (handover > 0 || p.open > 0)
  const problem = !p
    ? null
    : p.heldOutside
      ? `${p.item.name} cannot move to ${p.to.name}: ${p.heldOutside}`
      : p.onPurchase
        ? p.onPurchase
        : p.needsManager && !p.mayApprove
          ? `Work using ${p.item.name} is already recorded at ${p.from?.name}, so only a production manager can change its process.`
          : handover > p.available + 1e-9
            ? `Only ${n(p.available)} ${p.item.unit} is with ${p.from?.name} to hand over.`
            : moving && reason.trim().length < 3
              ? 'Say why the process changes.'
              : handover > 0 && (!givenById || !receivedById)
                ? `Say who handed the ${p.item.name} over and who received it.`
                : null

  const save = async () => {
    if (!p) return
    if (problem) return setError(problem)
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${moId}/materials/process`, {
        itemId,
        bomDepartmentId,
        operationId,
        handoverQty: p.same ? 0 : handover,
        reason: reason.trim() || null,
        givenById: givenById || null,
        receivedById: receivedById || null,
        alsoBom,
      })
      onSaved(res.message ?? 'Process changed.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the process.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={ArrowRightLeft}
      title={p ? `${p.item.name}: for ${p.to.process}` : 'Change the process'}
      subtitle={p ? `${p.mo.moNumber} · this order only${p.from ? ` · now drawn by ${p.from.name}` : ''}` : undefined}
      width="max-w-2xl"
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !p}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <ArrowRightLeft size={15} />} Change process
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={problem ? <span className="text-destructive">{problem}</span> : undefined}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {!p ? (
        <div className="skeleton h-40 w-full rounded-xl" />
      ) : (
        <div className="space-y-4" data-material-process>
          {/* Who, why — first, as every process window has them. */}
          {moving && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {handover > 0 && <EmployeeField label="Given by" value={givenById} onChange={setGivenById} ariaLabel="Given by" />}
              {handover > 0 && <EmployeeField label="Received by" value={receivedById} onChange={setReceivedById} ariaLabel="Received by" />}
              <label className="block sm:col-span-2">
                <span className="form-label">Reason</span>
                <input className="form-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Why it is now for this process" aria-label="Reason" />
              </label>
            </div>
          )}
          {!p.to.onRoute && (
            <p className="warn-text rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              {p.to.process} is not a stage on this order: this material won&apos;t be checked at any stage.
            </p>
          )}
          {p.same ? (
            <p className="text-muted-foreground text-sm">Nothing was asked of the store for another department, so nothing moves.</p>
          ) : (
            <>
              <div className="border-border rounded-lg border px-3 py-3" data-handover>
                <p className="text-foreground text-sm font-medium">
                  Move {n(handover)} {p.item.unit} {p.item.name} from {p.from?.name} to {p.to.name}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <StepInput
                    decimals
                    className="form-input h-9 w-36 text-right tabular-nums"
                    value={qty}
                    max={p.available}
                    onValueChange={setQty}
                    aria-label="Quantity handed over"
                    aria-invalid={handover > p.available + 1e-9}
                  />
                  <span className="text-muted-foreground text-xs">
                    of {n(p.available)} {p.item.unit} with {p.from?.name}
                    {p.usedAtOld > 0 ? ` (${n(p.usedAtOld)} already used there)` : ''}. Lower it if less was really handed over: what is not moved stays with {p.from?.name}, to be
                    returned to the store.
                  </span>
                </div>
              </div>
              {p.open > 0 && (
                <p className="text-sm" data-open-part>
                  {n(p.open)} {p.item.unit} still to issue moves from {[...new Set(p.lines.map((l) => l.mrNumber))].join(', ')} to {p.to.name}&apos;s requisition. The total asked
                  stays the same.
                </p>
              )}
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-primary" checked={alsoBom} onChange={(e) => setAlsoBom(e.target.checked)} aria-label="Also update the BOM for future orders" />
            Also update the BOM for future orders
          </label>
          {alsoBom && <p className="text-muted-foreground -mt-2 text-xs">The change goes into the BOM&apos;s draft (a new draft version if there is none), to approve. Running orders keep their own version.</p>}
        </div>
      )}
    </FormFrame>
  )
}
