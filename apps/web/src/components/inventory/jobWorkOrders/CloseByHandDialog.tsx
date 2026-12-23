'use client'

import { useEffect, useState } from 'react'
import { Loader2, PackageX } from 'lucide-react'
import { api, apiErrorMessage, currentUser } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { ReasonSelect } from './InspectDialog'
import { PAID_BY, type LossReason } from './orderTypes'

/*
 * Close by hand (D2; owner, 12 Dec 2026): what is still out at the job worker
 * is written off as LOST — never as process loss — with a loss reason, and so
 * who pays. Someone who approves stock other than the person who sent the
 * challan; above the value limit (Settings → Preferences → Job work) only
 * someone given that right by name. When the job worker pays, a debit-note proposal goes
 * on the Settle list.
 */
export function CloseByHandDialog({
  challan,
  onClose,
  onSaved,
}: {
  challan: { id: string; challanNumber: string; jobWorkerName: string; stillOut: string; sentByName?: string | null }
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [reasons, setReasons] = useState<LossReason[]>([])
  const [reasonId, setReasonId] = useState('')
  const [why, setWhy] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: LossReason[] }>('/inventory/job-work/receipts/loss-reasons', { fresh: true })
      .then((r) => setReasons(r.data))
      .catch(() => setReasons([]))
  }, [])

  const picked = reasons.find((x) => x.id === reasonId)
  const missing = [!reasonId && 'a loss reason', why.trim().length < 5 && 'why it is being closed'].filter(Boolean) as string[]

  const save = async () => {
    if (missing.length) {
      setError(`Still needed: ${missing.join(' and ')}.`)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/inventory/job-work/${challan.id}/close`, { reason: why.trim(), lossReasonId: reasonId })
      onSaved(res.message ?? `${challan.challanNumber} closed.`)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not close it.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={PackageX}
      title={`Close ${challan.challanNumber} by hand`}
      subtitle={`What is still at ${challan.jobWorkerName} is written off as lost there, on a receipt of its own.`}
      width="max-w-xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <PackageX size={15} />} Write off as lost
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
      <Section icon={PackageX} title="Write off">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <div className="block min-w-0">
            <span className="form-label">Date</span>
            <span className="form-input block cursor-default truncate bg-muted/30">{formatDate(new Date())}</span>
          </div>
          <div className="block min-w-0">
            <span className="form-label">Written off by</span>
            <span className="form-input block cursor-default truncate bg-muted/30">{currentUser()?.name ?? 'You'}</span>
          </div>
          <div className="block min-w-0 sm:col-span-2">
            <span className="form-label">Still out, to write off</span>
            <span className="form-input block cursor-default bg-muted/30">{challan.stillOut}</span>
          </div>
          <label className="block min-w-0 sm:col-span-2">
            <span className="form-label">Loss reason *</span>
            <ReasonSelect reasons={reasons} kind={null} value={reasonId} onChange={setReasonId} label="Why it is lost" />
            {picked && (
              <span className="text-muted-foreground mt-1 block text-xs">
                Who pays: <b className="text-foreground">{PAID_BY[picked.paidBy]}</b>
                {picked.paidBy === 'VENDOR' ? ' — it goes on the Settle list for a debit note, at the value it left at.' : ' — recorded only.'}
              </span>
            )}
          </label>
          <label className="block min-w-0 sm:col-span-2">
            <span className="form-label">Why close it now *</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. The unit says the rest was lost in their fire" />
          </label>
        </div>
        <p className="text-muted-foreground mt-3 text-xs">
          Someone who approves stock does this{challan.sentByName ? `, not ${challan.sentByName} who sent it` : ', not the person who sent it'}. Above the value limit in Settings → Preferences → Job work, only someone given &quot;Write off large job work losses&quot; can.
        </p>
      </Section>
    </FormFrame>
  )
}
