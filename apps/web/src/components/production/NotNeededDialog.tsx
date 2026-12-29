'use client'

import { useState } from 'react'
import { Ban, ClipboardList, Info, Loader2 } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

/*
 * "Not needed on this order" (29 Dec 2026, the owner: "002 is not necessary for production and we want to complete
 * production without that item"). Who and when at the top, as every process window; the reason; then what it does.
 * Opened from the order's Materials (by plan row) or the Approve window (by a requisition's line).
 */

export type NotNeededTarget = { itemId: string; bomDepartmentId: string } | { mrLineId: string }

export function NotNeededDialog({
  moId,
  moNumber,
  item,
  target,
  still,
  onClose,
  onSaved,
}: {
  moId: string
  moNumber?: string | null
  item: { name: string; code: string }
  target: NotNeededTarget
  /** What is still asked for it and not issued, in words ("60 pcs on MR-2627-0007"), when there is any. */
  still?: string | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const me = currentUser() as { name?: string } | null
  const short = reason.trim().length < 3

  const save = async () => {
    setTried(true)
    if (short) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${moId}/materials/not-needed`, { ...target, reason: reason.trim() })
      onSaved(res.message ?? `${item.name.trim()} is not needed on this order.`)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save it.')
    } finally {
      setSaving(false)
    }
  }
  const fact = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground mt-1 break-words font-semibold">{value}</dd>
    </div>
  )

  return (
    <FormFrame
      icon={Ban}
      title={`${item.name.trim()}: not needed on this order`}
      subtitle={moNumber ? `${moNumber} · this order only; the BOM stays as it is` : 'This order only; the BOM stays as it is'}
      width="max-w-2xl"
      layer="z-[60]"
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving} data-not-needed-save>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Ban size={15} />} Mark not needed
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
      <Section icon={ClipboardList} title="Details">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          {fact(
            'Material',
            <>
              {item.name.trim()}
              <span className="text-muted-foreground block font-mono text-[11px] font-normal">{item.code}</span>
            </>,
          )}
          {fact('Order', moNumber || '—')}
          {fact('Marked by', me?.name || '—')}
          {fact('Date', formatDate(new Date()))}
        </dl>
        <label className="mt-4 block">
          <span className="text-foreground mb-1 block text-sm font-medium">
            Why is it not needed? <span className="text-destructive">*</span>
          </span>
          <textarea
            className="form-input min-h-[72px] w-full py-2"
            value={reason}
            maxLength={500}
            autoFocus
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void save()
            }}
            placeholder="For example: the buyer does not want a supporter in this order"
            aria-label="Why it is not needed"
            aria-invalid={tried && short}
            data-not-needed-reason
          />
          {tried && short && <span className="warn-text mt-1 block text-xs">Say why it is not needed, in a few words.</span>}
        </label>
      </Section>

      <Section icon={Info} title="What happens">
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
          <li>This order asks for no more of it, and its stage on the floor stops waiting for it.</li>
          <li>{still ? <>Still asked and not issued — let go: <span className="text-foreground font-medium">{still}</span>. What was already issued stays issued.</> : 'Nothing is still asked for it, so no requisition changes.'}</li>
          <li>To take it off the BOM for future orders, open the order&apos;s BOM summary and press Change BOM.</li>
          <li>Changed your mind? Press Needed again on the order&apos;s Materials.</li>
        </ul>
      </Section>
    </FormFrame>
  )
}
