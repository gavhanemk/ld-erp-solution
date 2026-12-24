'use client'

import { bundleTail } from '@ld-erp/shared'
import { useEffect, useMemo, useState } from 'react'
import { Loader2, PackageOpen, Receipt, Truck } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { allScanned, BundleQtyTable, capturedNow, overRows, type QtyColumn, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { ProcessFieldsForm } from './ProcessFieldsForm'
import { newClientKey, pcs, type Flow } from './types'
import { fieldData, fieldProblem, fieldsAt, type FieldValues } from '@/lib/processFields'

/** How the order charges: its rate, by what, and the stitches in a piece when per 1,000 stitches. */
interface OrderTerms {
  rate: number | null
  basis: string
  stitchesPerPiece: number | null
}

/**
 * Pieces back from an outside unit on a job work order, counted by bundle.
 * Accepted ones are done at the step and can go on; failed and damaged ones
 * wait for a decision, and their loss reason says who pays: the unit earns its
 * charge on ones we pay for, and ones it pays for go on a debit note. Pieces it
 * had to put right are not paid for twice.
 */
export function VendorReturnDialog({ flow, jobWorkOrderId, onClose, onSaved }: { flow: Flow; jobWorkOrderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const jwo = flow.jobWorkOrders.find((j) => j.id === jobWorkOrderId)!
  const step = flow.steps.find((s) => s.id === jwo.step.id)!
  const [terms, setTerms] = useState<OrderTerms | null>(null)
  useEffect(() => {
    let alive = true
    api
      .get<{ data: OrderTerms }>(`/production/job-work-orders/${jwo.id}/terms`)
      .then((r) => alive && setTerms(r.data))
      .catch(() => {
        // Read as by the piece; the save still checks.
      })
    return () => {
      alive = false
    }
  }, [jwo.id])
  const byKg = terms?.basis === 'PER_KG'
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
            colour: b.line?.color ?? null,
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
    { key: 'accepted', label: 'Good' },
    { key: 'rejected', label: 'Rejected', bad: true },
    { key: 'damaged', label: 'Damaged', bad: true },
    // Not come back and not accounted for (24 Dec 2026, G5).
    { key: 'short', label: 'Short', bad: true },
  ]
  // More back than they held: only a production manager accepts it, with a reason (G5), as at the count-in.
  const manager = can('production', 'approve')
  const [excessOk, setExcessOk] = useState(false)
  const [excessWhy, setExcessWhy] = useState('')
  const [values, setValues] = useState<QtyValues>({})
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [chargeQty, setChargeQty] = useState<string | null>(null)
  const [billNo, setBillNo] = useState('')
  const [billDate, setBillDate] = useState('')
  const [weightKg, setWeightKg] = useState('')
  const [reason, setReason] = useState('')
  const [personName, setPersonName] = useState('')
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Who counted for the step (R37), the bundles scanned (R20–R23), and why each lot failed or is damaged (§4.4).
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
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
      short: v(r.id, 'short'),
      rejectedReasonId: why[r.id]?.rejected || null,
      damagedReasonId: why[r.id]?.damaged || null,
    }))
    .filter((l) => l.accepted + l.rejected + l.damaged + l.short > 0)
  // Who pays for failed or damaged pieces, by their loss reason (as the save works it out): ones we pay
  // for earn the unit its charge, ones it pays for go on a debit note. With no reason, damaged is theirs.
  const paidByOf = new Map(loss.reasons.map((r) => [r.id, (r as { paidBy?: string }).paidBy ?? null]))
  const payer = (id: string | null, what: 'rejected' | 'damaged') => {
    const by = id ? paidByOf.get(id) : null
    return { earns: by ? by !== 'VENDOR' : false, theyPay: by ? by === 'VENDOR' : what === 'damaged' }
  }
  // Fresh work comes off first: the accepted pieces from it, then failed or damaged ones we pay for, are what is paid for.
  let freshGood = 0
  let earnable = 0
  let theyPay = 0
  for (const l of lines) {
    const work = rows.find((r) => r.id === l.bundleId)?.work ?? 0
    const fromWork = Math.min(l.accepted + l.rejected + l.damaged, work)
    const rej = payer(l.rejectedReasonId, 'rejected')
    const dmg = payer(l.damagedReasonId, 'damaged')
    const earned = (rej.earns ? l.rejected : 0) + (dmg.earns ? l.damaged : 0)
    const freshAccepted = Math.min(l.accepted, fromWork)
    freshGood += freshAccepted + Math.min(fromWork - freshAccepted, earned)
    earnable += l.accepted + earned
    theyPay += (rej.theyPay ? l.rejected : 0) + (dmg.theyPay ? l.damaged : 0)
  }
  const charge = chargeQty === null ? freshGood : Number(chargeQty) || 0
  const bad = lines.reduce((s, l) => s + l.rejected + l.damaged, 0)
  // Charged by the kg: the accepted and failed pieces are weighed as they come back.
  const weighed = lines.reduce((s, l) => s + l.accepted + l.rejected, 0)
  const kg = Number(weightKg) || 0
  const over = overRows(rows, values, columns)
  const unexplained = loss.required ? lines.find((l) => (l.rejected && !l.rejectedReasonId) || (l.damaged && !l.damagedReasonId)) : undefined
  const blocker = !lines.length
    ? 'Enter what came back.'
    : over.length && !manager
      ? `More back than they held for ${bundleTail(over[0].code)} (${pcs(over[0].available)} pending): only a production manager can accept it.`
      : over.length && !excessOk
        ? `More back than they held for ${bundleTail(over[0].code)} (${pcs(over[0].available)} pending): tick “Accept more than they held” and say why.`
        : over.length && excessWhy.trim().length < 3
          ? 'Say why more came back than they held.'
      : unexplained
        ? `${rows.find((r) => r.id === unexplained.bundleId)?.code ?? 'A bundle'}: say why the ${
            unexplained.rejected && !unexplained.rejectedReasonId
              ? `${unexplained.rejected} ${unexplained.rejected === 1 ? 'piece is' : 'pieces are'} rejected`
              : `${unexplained.damaged} ${unexplained.damaged === 1 ? 'piece is' : 'pieces are'} damaged or lost`
          }.`
        : bad && !loss.required && reason.trim().length < 3
          ? 'Say what was wrong with the rejected or damaged pieces.'
          : byKg && weighed > 0 && !(kg > 0)
            ? `${jwo.orderNumber} is charged by the kg: enter what the ${pcs(weighed)} pieces back weigh.`
            : charge > earnable
              ? `Pieces charged can be at most ${pcs(earnable)}: what came back${theyPay ? `, less the ${pcs(theyPay)} ${jwo.vendor.name} pays for` : ''}.`
              : fieldProblem(backFields, fieldValues, lines.some((l) => l.accepted > 0))
  // The charge in the order's own terms: by the dozen, the kg of pieces or 1,000 stitches, else by the piece.
  const rate = terms?.rate ?? jwo.rate
  const chargedQty =
    terms?.basis === 'PER_DOZEN'
      ? charge / 12
      : byKg && weighed > 0 && kg > 0
        ? (charge * kg) / weighed
        : terms?.basis === 'PER_1000_STITCHES'
          ? (charge * (terms.stitchesPerPiece ?? 0)) / 1000
          : charge
  const chargeWords =
    rate == null
      ? `Charge ${pcs(charge)} — ${jwo.orderNumber} has no rate yet, so the charge waits for one`
      : `Charge ${pcs(charge)} pcs${
          terms?.basis === 'PER_DOZEN'
            ? ` (${chargedQty.toFixed(2)} doz)`
            : byKg
              ? ` (${chargedQty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} kg)`
              : terms?.basis === 'PER_1000_STITCHES'
                ? ` (${chargedQty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} thousand stitches)`
                : ''
        } × ₹${rate} = ₹${(chargedQty * rate).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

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
        weightKg: byKg && kg > 0 ? kg : null,
        billNo: billNo.trim() || null,
        billDate: billDate || null,
        reason: reason.trim() || null,
        excess: over.length && excessOk ? { reason: excessWhy.trim() } : null,
        personName: personName.trim() || null,
        data: fieldData(backFields, fieldValues),
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(lines, scanned),
        addedHow: addedHowFor(lines.map((l) => l.bundleId), added.how),
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Recorded.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record the return.')
    } finally {
      setSaving(false)
    }
  }

  const back = lines.reduce((s, l) => s + l.accepted + l.rejected + l.damaged + l.short, 0)
  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={PackageOpen}
      title={`Back from ${jwo.vendor.name}`}
      subtitle={`${jwo.orderNumber} · ${step.name} for ${flow.mo.moNumber} · they hold ${pcs(jwo.held)}`}
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <PackageOpen size={15} />} Receive{back ? ` · ${pcs(back)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : chargeWords}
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
        {over.length > 0 && (
          <div className="border-border mb-2 rounded-lg border p-3 text-sm" data-excess>
            <p className="warn-text">
              More back than {jwo.vendor.name} held for {over.map((r) => bundleTail(r.code)).join(', ')}.{' '}
              {manager ? 'Accept it only if more really came back, and say why.' : 'Only a production manager can accept more back than they held: count again, or ask the production manager.'}
            </p>
            {manager && (
              <div className="mt-2 grid gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-primary h-4 w-4" checked={excessOk} onChange={(e) => setExcessOk(e.target.checked)} />
                  Accept more than they held (production manager)
                </label>
                <input className="form-input" value={excessWhy} maxLength={300} placeholder="Why more came back" disabled={!excessOk} onChange={(e) => setExcessWhy(e.target.value)} aria-label="Why more came back than they held" />
              </div>
            )}
          </div>
        )}
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, val) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: val } }))}
          availableLabel="Pending pcs"
          allowOver
          fill={{ label: 'All good', column: 'accepted' }}
          empty={`${jwo.vendor.name} holds nothing of this order now.`}
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this return', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: step.name }}
          extraColumns={
            loss.reasons.length
              ? [
                  {
                    key: 'why',
                    label: 'Why rejected / damaged',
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
                              label={`${r.code} rejected: why`}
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
            <div className="form-input text-muted-foreground tabular-nums">
              {rate == null
                ? 'Not set yet'
                : `₹${rate} ${terms?.basis === 'PER_DOZEN' ? 'a dozen' : byKg ? 'a kg' : terms?.basis === 'PER_1000_STITCHES' ? 'per 1,000 stitches' : 'a piece'}`}
            </div>
          </div>
          {byKg && (
            <label className="block">
              <span className="form-label">Weight (kg)</span>
              <StepInput
                decimals
                className={`form-input text-right tabular-nums ${weighed > 0 && !(kg > 0) ? 'border-destructive/60' : ''}`}
                value={weightKg}
                step={0.5}
                placeholder="0"
                onValueChange={setWeightKg}
                aria-label="Weight in kg"
              />
              <span className="text-muted-foreground mt-1 block text-[11px]">The good and rejected pieces, as they came back.</span>
            </label>
          )}
          <label className="block">
            <span className="form-label">Their bill no.</span>
            <input className="form-input" value={billNo} maxLength={60} placeholder="When it comes" onChange={(e) => setBillNo(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Bill date</span>
            <input type="date" className="form-input" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </label>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          Pieces charged starts at the good ones from fresh work, with rejected or damaged ones whose reason says we pay; pieces sent back to put right are not paid for again. Their bill is booked
          from this charge under Inventory → Job Work Out → Settle &amp; bills; pieces whose reason says they pay are proposed there as a debit note to them
          {theyPay ? ` (${pcs(theyPay)} on this return)` : ''}.
        </p>
      </Section>
    </FormFrame>
  )
}
