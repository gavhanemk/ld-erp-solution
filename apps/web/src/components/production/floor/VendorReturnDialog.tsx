'use client'

import { useMemo, useState } from 'react'
import { Loader2, PackageOpen, Receipt, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { allScanned, BundleQtyTable, capturedNow, overRows, type QtyColumn, type QtyValues } from './BundleQtyTable'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { ProcessFieldsForm } from './ProcessFieldsForm'
import { newClientKey, pcs, type Flow } from './types'
import { fieldData, fieldProblem, fieldsAt, type FieldValues } from '@/lib/processFields'

/**
 * Pieces back from an outside unit on a job work order, counted by bundle.
 * Accepted ones are done at the step and can go on; failed and damaged ones
 * wait for a decision — damaged or lost at the unit is chargeable to it.
 * The charge is the agreed rate on what came back good from fresh work:
 * pieces it had to put right are not paid for twice.
 */
export function VendorReturnDialog({ flow, jobWorkOrderId, onClose, onSaved }: { flow: Flow; jobWorkOrderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const jwo = flow.jobWorkOrders.find((j) => j.id === jobWorkOrderId)!
  const step = flow.steps.find((s) => s.id === jwo.step.id)!
  const rows = useMemo(
    () =>
      flow.bundles
        .map((b) => {
          const work = b.places.filter((p) => p.stepId === step.id && p.vendorId === jwo.vendor.id && p.bucket === 'WIP').reduce((s, p) => s + p.qty, 0)
          const rework = b.places.filter((p) => p.stepId === step.id && p.vendorId === jwo.vendor.id && p.bucket === 'REWORK').reduce((s, p) => s + p.qty, 0)
          return {
            id: b.id,
            code: b.code,
            size: b.size?.code ?? null,
            line: b.line ? `${b.line.style} ${b.line.color}` : null,
            available: work + rework,
            work,
            note: rework ? `${rework} sent back to put right` : null,
            bundleNo: b.bundleNo,
          }
        })
        .filter((r) => r.available > 0)
        .sort((a, b) => a.bundleNo - b.bundleNo),
    [flow, step.id, jwo.vendor.id],
  )
  const columns: QtyColumn[] = [
    { key: 'accepted', label: 'Accepted' },
    { key: 'rejected', label: 'Failed', bad: true },
    { key: 'damaged', label: 'Damaged / lost', bad: true },
  ]
  const [values, setValues] = useState<QtyValues>({})
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [chargeQty, setChargeQty] = useState<string | null>(null)
  const [billNo, setBillNo] = useState('')
  const [billDate, setBillDate] = useState('')
  const [reason, setReason] = useState('')
  const [personName, setPersonName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Who counted for the step (R37), the bundles scanned (R20–R23), and why each lot failed or is damaged (§4.4).
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  const loss = useLossReasons()
  const [why, setWhy] = useState<Record<string, { damaged?: string; rejected?: string }>>({})
  // What the process asks when goods come back from a unit (docs/16 R31).
  const backFields = fieldsAt(step.captureFields, 'return')
  const [fieldValues, setFieldValues] = useState<FieldValues>({})

  const v = (id: string, k: string) => Number(values[id]?.[k]) || 0
  const lines = rows
    .map((r) => ({
      bundleId: r.id,
      accepted: v(r.id, 'accepted'),
      rejected: v(r.id, 'rejected'),
      damaged: v(r.id, 'damaged'),
      rejectedReasonId: why[r.id]?.rejected || null,
      damagedReasonId: why[r.id]?.damaged || null,
    }))
    .filter((l) => l.accepted + l.rejected + l.damaged > 0)
  // Fresh work comes off first; good pieces from it are what is paid for.
  const freshGood = rows.reduce((s, r) => s + Math.min(v(r.id, 'accepted'), r.work), 0)
  const charge = chargeQty === null ? freshGood : Number(chargeQty) || 0
  const bad = lines.reduce((s, l) => s + l.rejected + l.damaged, 0)
  const over = overRows(rows, values, columns)
  const unexplained = loss.required ? lines.find((l) => (l.rejected && !l.rejectedReasonId) || (l.damaged && !l.damagedReasonId)) : undefined
  const blocker = !lines.length
    ? 'Enter what came back.'
    : over.length
      ? `${jwo.vendor.name} holds only ${over[0].available} of ${over[0].code}.`
      : unexplained
        ? `${rows.find((r) => r.id === unexplained.bundleId)?.code ?? 'A bundle'}: say why the ${
            unexplained.rejected && !unexplained.rejectedReasonId
              ? `${unexplained.rejected} ${unexplained.rejected === 1 ? 'piece' : 'pieces'} failed`
              : `${unexplained.damaged} ${unexplained.damaged === 1 ? 'piece is' : 'pieces are'} damaged or lost`
          }.`
        : bad && !loss.required && reason.trim().length < 3
          ? 'Say what was wrong with the failed or damaged pieces.'
          : fieldProblem(backFields, fieldValues, lines.some((l) => l.accepted > 0))

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/job-work-orders/${jwo.id}/return`, {
        lines,
        theirChallanNo: theirChallanNo.trim() || null,
        eventDate: date,
        chargeQty: charge,
        billNo: billNo.trim() || null,
        billDate: billDate || null,
        reason: reason.trim() || null,
        personName: personName.trim() || null,
        data: fieldData(backFields, fieldValues),
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(lines, scanned),
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Recorded.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record the return.')
    } finally {
      setSaving(false)
    }
  }

  const back = lines.reduce((s, l) => s + l.accepted + l.rejected + l.damaged, 0)
  return (
    <FormFrame
      icon={PackageOpen}
      title={`Back from ${jwo.vendor.name}`}
      subtitle={`${jwo.orderNumber} · ${step.name} for ${flow.mo.moNumber} · they hold ${pcs(jwo.held)}`}
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !!blocker}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <PackageOpen size={15} />} Record {back ? `${pcs(back)} back` : 'return'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <span className="warn-text">{blocker}</span> : jwo.rate == null ? `Charge ${pcs(charge)} — ${jwo.orderNumber} has no rate yet, so the charge waits for one` : `Charge ${pcs(charge)} × ₹${jwo.rate} = ₹${(charge * jwo.rate).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* Their challan, when it came and who counted it — first, as the sending window has its own. */}
      <Section icon={Truck} title={`From ${jwo.vendor.name}`}>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Their challan no.</span>
            <input className="form-input" value={theirChallanNo} maxLength={60} onChange={(e) => setTheirChallanNo(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Received on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Counted by</span>
            <input className="form-input" value={personName} maxLength={120} onChange={(e) => setPersonName(e.target.value)} />
          </label>
          <ContractorField operationId={step.operationId} planned={step.contractor} value={contractorId} onChange={setContractorId} label="Contractor (our side)" />
        </div>
      </Section>
      {backFields.length > 0 && (
        <Section icon={PackageOpen} title={`${step.name} records`}>
          <ProcessFieldsForm fields={backFields} values={fieldValues} onChange={(k, x) => setFieldValues((f) => ({ ...f, [k]: x }))} requireFilled={lines.some((l) => l.accepted > 0)} idPrefix="back" />
        </Section>
      )}
      <Section icon={PackageOpen} title="Counted back, bundle by bundle">
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, val) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: val } }))}
          availableLabel="With them"
          fill={{ label: 'All accepted', column: 'accepted' }}
          empty={`${jwo.vendor.name} holds nothing of this order now.`}
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this return' }}
          extraColumns={
            loss.reasons.length
              ? [
                  {
                    key: 'why',
                    label: 'Why failed / damaged',
                    width: 'w-48',
                    cell: (r) => {
                      const rej = v(r.id, 'rejected')
                      const dmg = v(r.id, 'damaged')
                      if (!rej && !dmg) return <span className="text-muted-foreground text-xs">—</span>
                      return (
                        <div className="space-y-1">
                          {rej > 0 && (
                            <ReasonPick
                              reasons={loss.reasons}
                              value={why[r.id]?.rejected ?? ''}
                              onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], rejected: id } }))}
                              label={`${r.code} failed: why`}
                              missing={loss.required && !why[r.id]?.rejected}
                            />
                          )}
                          {dmg > 0 && (
                            <ReasonPick
                              reasons={loss.reasons}
                              value={why[r.id]?.damaged ?? ''}
                              onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], damaged: id } }))}
                              label={`${r.code} damaged: why`}
                              missing={loss.required && !why[r.id]?.damaged}
                            />
                          )}
                        </div>
                      )
                    },
                  },
                ]
              : []
          }
        />
        {/* Only for the failed and damaged pieces just entered. */}
        {bad > 0 && (
          <label className="mt-3 block">
            <span className="form-label">{loss.required ? 'A note on what was wrong (optional)' : 'What was wrong'}</span>
            <input className="form-input" value={reason} maxLength={500} placeholder="Uneven wash; 4 torn in the drum" onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
      </Section>
      <Section icon={Receipt} title="Their charge">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Pieces charged</span>
            <StepInput className="form-input text-right tabular-nums" value={chargeQty ?? String(freshGood)} onValueChange={setChargeQty} aria-label="Pieces charged" />
          </label>
          <div className="block">
            <span className="form-label">Rate (the order&apos;s)</span>
            <div className="form-input text-muted-foreground tabular-nums">{jwo.rate == null ? 'Not set yet' : `₹${jwo.rate} a piece`}</div>
          </div>
          <label className="block">
            <span className="form-label">Their bill no.</span>
            <input className="form-input" value={billNo} maxLength={60} placeholder="When it comes" onChange={(e) => setBillNo(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Bill date</span>
            <input type="date" className="form-input" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </label>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">Pieces charged starts at the good ones from fresh work; pieces sent back to put right are not paid for again. Their bill is booked from this charge under Inventory → Job Work Out → Settle &amp; bills; damaged pieces are proposed there as a debit note to them.</p>
      </Section>
    </FormFrame>
  )
}
