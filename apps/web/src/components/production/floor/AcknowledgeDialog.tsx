'use client'

import { useState } from 'react'
import { Camera, CheckCircle2, Handshake, Loader2 } from 'lucide-react'
import { bundleTail } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { pcs } from './types'
import type { CardTrim } from './TrimsSettleDialog'

/*
 * Acknowledge a challan at handover (Step 2 of the after-cutting work, 24 Dec 2026; the owner's decision 3): the
 * outside contractor counts the bundles and signs the printed challan; staff scan its QR on a phone, enter the
 * contractor's count of each bundle and who signed, optionally a photo of the signed challan, and save. What was
 * sent never changes; a different count is kept beside it and the production manager is told.
 */

export interface AckView {
  id: string
  transferNumber: string
  status: string
  outside: boolean
  vendor: string | null
  toStep: string
  mo: { id: string; moNumber: string }
  dispatchDate: string
  expectedBackOn: string | null
  partsSent: string | null
  issuedBy: string | null
  lines: Array<{ id: string; code: string; size: string | null; sent: number; acknowledged: number | null; received: number }>
  acknowledged: { at: string; by: string | null; signedBy: string | null; how: string | null; photo: boolean } | null
  /** The contractor the card gave its bundles to (our own floor). */
  contractor?: string | null
  /** The trims that went with it (Step 3). */
  trims?: CardTrim[]
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—')

export function AcknowledgeDialog({ view, onClose, onSaved }: { view: AckView; onClose: () => void; onSaved: (message: string) => void }) {
  const [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(view.lines.map((l) => [l.id, String(l.sent)])))
  const [signedBy, setSignedBy] = useState('')
  const [photo, setPhoto] = useState<{ path: string; name: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const sent = view.lines.reduce((s, l) => s + l.sent, 0)
  const counted = view.lines.reduce((s, l) => s + (Number(counts[l.id]) || 0), 0)
  const off = view.lines.filter((l) => counts[l.id] !== '' && Number(counts[l.id]) !== l.sent)
  const blank = view.lines.find((l) => counts[l.id] === '')
  const problem = blank ? `Count ${bundleTail(blank.code)}: every bundle on the challan is counted.` : !signedBy.trim() ? 'Say who signed the challan.' : null

  const attach = async (file: File | null) => {
    if (!file) return
    setUploading(true)
    setError(null)
    try {
      const r = await api.post<{ data: { uploadUrl: string; storagePath: string } }>(`/production/transfers/${view.id}/ack-photo-url`, { fileName: file.name, sizeBytes: file.size })
      const put = await fetch(r.data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } })
      if (!put.ok) throw new Error('upload')
      setPhoto({ path: r.data.storagePath, name: file.name })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The photo could not be uploaded. Save without it, or try again.')
    } finally {
      setUploading(false)
    }
  }

  const save = async () => {
    setTried(true)
    if (problem || saving) return
    setSaving(true)
    setError(null)
    try {
      const r = await api.post<{ message?: string }>(`/production/transfers/${view.id}/acknowledge`, {
        lines: view.lines.map((l) => ({ lineId: l.id, qty: Number(counts[l.id]) || 0 })),
        signedBy: signedBy.trim(),
        photoPath: photo?.path ?? null,
      })
      onSaved(r.message ?? 'Acknowledged.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the acknowledgement.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      primaryInHeader={false}
      icon={Handshake}
      title="Acknowledge handover"
      subtitle={`${view.transferNumber} · ${view.vendor ?? 'outside unit'} · ${view.toStep}`}
      width="max-w-xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || uploading}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Acknowledge · {pcs(counted)} pcs
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={tried && problem ? <span className="warn-text">{problem}</span> : off.length ? <span className="warn-text">{pcs(counted)} of {pcs(sent)} pcs: the production manager will be told</span> : `${pcs(sent)} pcs sent on ${day(view.dispatchDate)}`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Handshake} title="What the unit counted">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label className="block">
            <span className="form-label">Signed by *</span>
            <input
              className={`form-input ${tried && !signedBy.trim() ? 'border-red-500' : ''}`}
              value={signedBy}
              maxLength={120}
              placeholder="Name on the signed challan"
              onChange={(e) => setSignedBy(e.target.value)}
              autoFocus
            />
            {tried && !signedBy.trim() && <span className="mt-1 block text-[11px] text-red-400">Say who signed the challan.</span>}
          </label>
          <div className="block">
            <span className="form-label">Photo of the signed challan</span>
            <label className="btn-secondary h-10 w-full cursor-pointer justify-center">
              {uploading ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />} {photo ? 'Photo added — change it' : 'Take or pick a photo (optional)'}
              <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => void attach(e.target.files?.[0] ?? null)} />
            </label>
            {photo && <span className="text-muted-foreground mt-1 block truncate text-[11px]">{photo.name}</span>}
          </div>
        </div>
        <div className="border-border mt-3 rounded-lg border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-muted-foreground border-border border-b text-left text-xs">
                <th className="px-2 py-1.5 font-medium">Bundle</th>
                <th className="px-2 py-1.5 font-medium">Size</th>
                <th className="px-2 py-1.5 text-right font-medium">Sent pcs</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">Counted pcs</th>
              </tr>
            </thead>
            <tbody>
              {view.lines.map((l) => {
                const differs = counts[l.id] !== '' && Number(counts[l.id]) !== l.sent
                return (
                  <tr key={l.id} className="border-border h-10 border-b last:border-b-0">
                    <td className="px-2 py-1 font-medium tabular-nums" title={l.code}>
                      {bundleTail(l.code)}
                    </td>
                    <td className="px-2 py-1">{l.size ?? '—'}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{pcs(l.sent)}</td>
                    <td className="px-2 py-1 text-right">
                      <StepInput
                        wheel={false}
                        className={`form-input ml-auto h-9 w-20 text-right tabular-nums ${differs ? 'border-amber-500/70' : tried && counts[l.id] === '' ? 'border-red-500' : ''}`}
                        value={counts[l.id] ?? ''}
                        onValueChange={(v) => setCounts((c) => ({ ...c, [l.id]: v }))}
                        onFocus={(e) => e.currentTarget.select()}
                        aria-label={`${bundleTail(l.code)} counted pcs`}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2} className="bg-secondary border-border border-t px-2 py-2 text-sm">
                  {view.lines.length} {view.lines.length === 1 ? 'bundle' : 'bundles'}
                </td>
                <td className="bg-secondary border-border border-t px-2 py-2 text-right font-semibold tabular-nums">{pcs(sent)}</td>
                <td className={`bg-secondary border-border border-t px-2 py-2 text-right font-semibold tabular-nums ${off.length ? 'warn-text' : ''}`}>{pcs(counted)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">The printed, signed challan stays the proof. What was sent stays {pcs(sent)} pcs whatever is counted here.</p>
      </Section>
    </FormFrame>
  )
}
