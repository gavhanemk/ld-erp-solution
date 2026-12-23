'use client'

import { useState } from 'react'
import { Loader2, Truck } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

export type TransportFields = {
  vehicleNo: string | null
  transporter: string | null
  lrNumber: string | null
  lrDate: string | null
  eWayBillNo: string | null
  eWayBillDate: string | null
}

const day = (v: string | null) => (v ? v.slice(0, 10) : '')

/** Transport and the e-way bill, added or corrected after a job work challan has gone out. */
export function TransportDialog({
  challanNumber,
  eWayNote,
  initial,
  saveUrl,
  onClose,
  onSaved,
}: {
  challanNumber: string
  /** The e-way check frozen on the challan, in words ("Needed: going to another state"). */
  eWayNote?: string | null
  initial: TransportFields
  saveUrl: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [vehicleNo, setVehicleNo] = useState(initial.vehicleNo ?? '')
  const [transporter, setTransporter] = useState(initial.transporter ?? '')
  const [lrNumber, setLrNumber] = useState(initial.lrNumber ?? '')
  const [lrDate, setLrDate] = useState(day(initial.lrDate))
  const [eWayBillNo, setEWayBillNo] = useState(initial.eWayBillNo ?? '')
  const [eWayBillDate, setEWayBillDate] = useState(day(initial.eWayBillDate))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const eWayNo = eWayBillNo.replace(/\s+/g, '')
  const eWayNoBad = eWayNo !== '' && !/^\d{12}$/.test(eWayNo)

  const save = async () => {
    if (eWayNoBad) {
      setError('The e-way bill number is 12 digits.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(saveUrl, {
        vehicleNo: vehicleNo.trim() || null,
        transporter: transporter.trim() || null,
        lrNumber: lrNumber.trim() || null,
        lrDate: lrDate || null,
        eWayBillNo: eWayNo || null,
        eWayBillDate: eWayBillDate || null,
      })
      onSaved(res.message ?? `${challanNumber}: transport saved.`)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save it.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Truck}
      title={`Transport · ${challanNumber}`}
      subtitle="The vehicle, transporter and e-way bill, added after the challan was saved. The change is kept in the history."
      width="max-w-xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />} Save
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Truck} title="Transport">
        {eWayNote && <p className="text-muted-foreground mb-3 text-xs">E-way bill · {eWayNote}</p>}
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <input className="form-input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Transporter</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={transporter} onChange={(e) => setTransporter(e.target.value)} placeholder="Own vehicle / none" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className={`form-input ${eWayNoBad ? 'border-red-500/60' : ''}`} value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} placeholder="12 digits" />
            {eWayNoBad && <span className="mt-1 block text-[11px] leading-snug text-red-500">12 digits</span>}
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill date</span>
            <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
          </label>
        </div>
      </Section>
    </FormFrame>
  )
}
