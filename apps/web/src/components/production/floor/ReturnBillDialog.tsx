'use client'

import { useState } from 'react'
import { Loader2, Receipt } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import type { JobWorkReturn } from './types'

/** Their bill for a return, when it comes: its number and date, and what it charges for. */
export function ReturnBillDialog({ vendor, ret, onClose, onSaved }: { vendor: string; ret: JobWorkReturn; onClose: () => void; onSaved: (message: string) => void }) {
  const [billNo, setBillNo] = useState(ret.billNo ?? '')
  const [billDate, setBillDate] = useState(ret.billDate?.slice(0, 10) ?? '')
  const [chargeQty, setChargeQty] = useState(String(ret.chargeQty))
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const blocker = !billNo.trim() ? 'Enter their bill number.' : null

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(`/production/job-work-returns/${ret.eventId}/bill`, {
        billNo: billNo.trim(),
        billDate: billDate || null,
        chargeQty: Number(chargeQty) || 0,
      })
      onSaved(res.message ?? 'Bill noted.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not note the bill.')
    } finally {
      setSaving(false)
    }
  }

  const rate = ret.chargeRate
  const amount = (Number(chargeQty) || 0) * rate
  return (
    <FormFrame
      icon={Receipt}
      title={`${vendor}'s bill`}
      subtitle={`For the return${ret.theirChallanNo ? ` on their challan ${ret.theirChallanNo}` : ''}: ${ret.accepted} accepted`}
      width="max-w-xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Receipt size={15} />} Note the bill
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })} before tax`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* In a titled card (4 Dec 2026), as the New Item form's. */}
      <Section icon={Receipt} title="Bill">
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <label className="block">
          <span className="form-label">Bill no.</span>
          <input className="form-input" value={billNo} maxLength={60} onChange={(e) => setBillNo(e.target.value)} />
        </label>
        <label className="block">
          <span className="form-label">Bill date</span>
          <input type="date" className="form-input" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </label>
        <label className="block">
          <span className="form-label">Pieces charged</span>
          <StepInput className="form-input text-right tabular-nums" value={chargeQty} onValueChange={setChargeQty} aria-label="Pieces charged" />
        </label>
        <div className="block">
          <span className="form-label">Rate (the order&apos;s)</span>
          <div className="form-input text-muted-foreground tabular-nums">₹{rate} a piece</div>
        </div>
      </div>
      <p className="form-help">This notes their bill number on the return. The bill itself is booked from the charge under Inventory → Job Work Out → Settle &amp; bills, where a rate above the order&apos;s needs approval.</p>
      </Section>
    </FormFrame>
  )
}
