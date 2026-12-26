'use client'

import { bundleTail } from '@ld-erp/shared'
import { useEffect, useMemo, useState } from 'react'
import { Loader2, Truck, Undo2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { allScanned, BundleQtyTable, capturedNow, overRows, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { bundleRows } from './useFlow'
import { EmployeeField } from './EmployeeField'
import { newClientKey, pcs, type Flow } from './types'

/** Whether a consignment needs an e-way bill (R12), as Send out works it out. */
interface EWayCheck {
  required: boolean
  blocks: boolean
  reason: string
}

/**
 * Failed or damaged pieces sent back to the unit that worked on them, to put
 * right, on a job-work challan of their own. They are held by the unit for
 * rework, and what comes back from it is not charged again. The challan takes
 * the e-way bill check and transport as any challan to a unit.
 */
export function SendBackDialog({ flow, jobWorkOrderId, onClose, onSaved }: { flow: Flow; jobWorkOrderId: string; onClose: () => void; onSaved: (message: string, transferId: string) => void }) {
  const jwo = flow.jobWorkOrders.find((j) => j.id === jobWorkOrderId)!
  const stepId = jwo.step.id
  const has = (bucket: 'REJECTED' | 'DAMAGED') => bundleRows(flow.bundles, { stepId, bucket }).length > 0
  const [from, setFrom] = useState<'REJECTED' | 'DAMAGED'>(has('REJECTED') ? 'REJECTED' : 'DAMAGED')
  const rows = useMemo(() => bundleRows(flow.bundles, { stepId, bucket: from }), [flow, stepId, from])
  const columns = [{ key: 'qty', label: 'Send back pcs' }]
  const [values, setValues] = useState<QtyValues>({})
  const [reason, setReason] = useState('')
  // Who hands them over, from Masters → Employees (24 Dec 2026).
  const [issuedById, setIssuedById] = useState('')
  // Bundles added by scan, tap or typing, like every send (24 Dec 2026).
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  const added = useAddedHow()
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [eWay, setEWay] = useState<EWayCheck | null>(null)
  const [eWayInputs, setEWayInputs] = useState<{ toWarehouseId: string | null; itemIds: string[] } | null>(null)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)

  const lines = rows.map((r) => ({ bundleId: r.id, qty: Number(values[r.id]?.qty) || 0 })).filter((l) => l.qty > 0)
  const total = lines.reduce((s, l) => s + l.qty, 0)
  const over = overRows(rows, values, columns)

  // What Send out's e-way check is asked with for these pieces: the unit's store and the goods.
  const firstBundle = lines[0]?.bundleId ?? rows[0]?.id ?? ''
  useEffect(() => {
    let alive = true
    api
      .get<{ data: { eWay: { toWarehouseId: string | null; itemIds: string[] } | null } }>(`/production/job-work-orders/${jwo.id}/terms${firstBundle ? `?bundleId=${firstBundle}` : ''}`)
      .then((r) => alive && setEWayInputs(r.data.eWay))
      .catch(() => alive && setEWayInputs(null))
    return () => {
      alive = false
    }
  }, [jwo.id, firstBundle])
  // The value they went out at: the order's latest challan's, as the save takes it.
  const perPiece = [...jwo.challans].filter((c) => !c.cancelled && c.valuePerPiece != null).sort((a, b) => b.date.localeCompare(a.date))[0]?.valuePerPiece ?? null
  const consignment = perPiece != null ? Math.round(perPiece * total * 100) / 100 : 0
  const eWayStore = eWayInputs?.toWarehouseId ?? ''
  const eWayItems = eWayInputs?.itemIds.join(',') ?? ''
  const eWayKnown = !!eWayInputs
  useEffect(() => {
    if (!eWayKnown || consignment <= 0) {
      setEWay(null)
      return
    }
    let live = true
    const t = setTimeout(() => {
      const q = new URLSearchParams({ jobWorkerId: jwo.vendor.id, value: String(consignment), itemIds: eWayItems, ...(eWayStore ? { toWarehouseId: eWayStore } : {}) })
      api
        .get<{ data: EWayCheck }>(`/inventory/job-work/e-way-check?${q}`, { fresh: true })
        .then((r) => live && setEWay(r.data))
        .catch(() => live && setEWay(null))
    }, 400)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [jwo.vendor.id, eWayKnown, consignment, eWayStore, eWayItems])
  const eWayNo = eWayBillNo.replace(/\s+/g, '')
  const eWayNoBad = eWayNo !== '' && !/^\d{12}$/.test(eWayNo)
  const eWayStops = !!eWay?.required && eWay.blocks && !eWayNo

  const blocker = !lines.length
    ? 'Enter how many go back.'
    : over.length
      ? `Only ${pcs(over[0].available)} pcs available for ${bundleTail(over[0].code)}`
      : reason.trim().length < 5
        ? 'Say what they are to put right.'
        : eWayNoBad
          ? 'The e-way bill number is 12 digits.'
          : eWayStops
            ? `${eWay!.reason}. Type the e-way bill number to send them back.`
            : null

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/job-work-orders/${jwo.id}/send-back`, {
        from,
        lines,
        reason: reason.trim(),
        issuedById: issuedById || null,
        scanned: allScanned(lines, scanned),
        addedHow: addedHowFor(lines.map((l) => l.bundleId), added.how),
        capturedAt: capturedNow(),
        vehicleNo: vehicleNo.trim() || null,
        transporter: transporter.trim() || null,
        lrNumber: lrNumber.trim() || null,
        lrDate: lrDate || null,
        eWayBillNo: eWayNo || null,
        eWayBillDate: eWayBillDate || null,
        dispatchDate: date,
        clientKey,
      })
      onSaved(res.message ?? 'Sent back.', res.data.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send them back.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={Undo2}
      title={`Back to ${jwo.vendor.name} to put right`}
      subtitle={`${jwo.orderNumber} · ${jwo.step.name} for ${flow.mo.moNumber} · on a job-work challan`}
      width="max-w-3xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />} Send back{total ? ` · ${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : null}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* Which pieces, what to put right, when and who — first, as the sending window has its own. */}
      <Section icon={Truck} title={`To ${jwo.vendor.name}`}>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Pieces</span>
            <SmartSelect
              className="form-input"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value as 'REJECTED' | 'DAMAGED')
                setValues({})
              }}
            >
              <option value="REJECTED" disabled={!has('REJECTED')}>
                Rejected on return
              </option>
              <option value="DAMAGED" disabled={!has('DAMAGED')}>
                Damaged
              </option>
            </SmartSelect>
          </label>
          <label className="block sm:col-span-1 lg:col-span-3">
            <span className="form-label">To put right</span>
            <input className="form-input" value={reason} maxLength={500} placeholder="Rewash: patchy colour" onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Sent on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Vehicle no.</span>
            <input className="form-input" value={vehicleNo} maxLength={30} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} />
          </label>
          <div className="sm:col-span-2">
            <EmployeeField label="Issued by" value={issuedById} onChange={setIssuedById} placeholder="Who hands them over" />
          </div>
          <label className="block">
            <span className="form-label">Transporter</span>
            <input className="form-input" value={transporter} maxLength={120} placeholder="Own vehicle / none" onChange={(e) => setTransporter(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} maxLength={60} placeholder="From the transporter's slip" onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          {eWay && (
            <p className={`text-xs sm:col-span-2 lg:col-span-4 ${eWayStops ? 'text-destructive' : eWay.required ? 'warn-text' : 'text-muted-foreground'}`}>
              <span className="font-medium">E-way bill</span> ·{' '}
              {eWay.required && eWay.blocks ? `${eWay.reason}. They do not go back without the number.` : eWay.required ? `${eWay.reason}. Add the number before the pieces leave.` : eWay.reason}
            </p>
          )}
          <label className="block">
            <span className="form-label">E-way bill no.</span>
            <input
              className={`form-input ${eWayNoBad || eWayStops ? 'border-destructive/60' : ''}`}
              value={eWayBillNo}
              maxLength={30}
              placeholder="12 digits"
              onChange={(e) => setEWayBillNo(e.target.value)}
            />
          </label>
          <label className="block">
            <span className="form-label">E-way bill date</span>
            <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
          </label>
        </div>
      </Section>
      <Section icon={Undo2} title="Going back">
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Available pcs"
          fill={{ label: 'All of them', column: 'qty' }}
          empty="None to send back."
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this send-back', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: undefined }}
        />
      </Section>
    </FormFrame>
  )
}
