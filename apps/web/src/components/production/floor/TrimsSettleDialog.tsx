'use client'

import { useState } from 'react'
import { CheckCircle2, Loader2, PackageCheck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'

/*
 * What became of a card's trims with its contractor (Step 3 of the after-cutting work, 24 Dec 2026): used,
 * returned, damaged, short — never more than the contractor still has. Returned trims go back into the store on
 * the requisition's floor return, at the rate they went out at; the rest were out of stock already.
 */

export interface CardTrim {
  id: string
  code: string
  name: string
  unit: string | null
  places: number
  mrNumber: string
  suggested: number | null
  issued: number
  used: number
  returned: number
  damaged: number
  short: number
  withContractor: number
  /** On a job-work challan: its HSN, value a unit and value. */
  hsn?: string | null
  rate?: number | null
  value?: number | null
}

const KEYS = ['used', 'returned', 'damaged', 'short'] as const
const WORDS: Record<(typeof KEYS)[number], string> = { used: 'Used', returned: 'Returned', damaged: 'Damaged', short: 'Short' }
const r3 = (v: number) => Math.round(v * 1000) / 1000

export function TrimsSettleDialog({
  transferId,
  card,
  contractor,
  trims,
  outside = false,
  onClose,
  onSaved,
}: {
  transferId: string
  card: string
  contractor: string | null
  trims: CardTrim[]
  /** At an outside unit: the unit's challan number is asked, for ITC-04. */
  outside?: boolean
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const open = trims.filter((t) => t.withContractor > 0)
  const [v, setV] = useState<Record<string, Record<string, string>>>({})
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const num = (id: string, k: string) => Number(v[id]?.[k]) || 0
  const taking = (t: CardTrim) => KEYS.reduce((s, k) => s + num(t.id, k), 0)
  const over = open.find((t) => taking(t) > t.withContractor + 1e-9)
  const any = open.some((t) => taking(t) > 0)
  const problem = over ? `${over.name}: only ${over.withContractor} ${over.unit ?? ''} is still with ${contractor ?? 'the contractor'}.` : !any ? 'Enter what became of the trims.' : null

  const save = async () => {
    if (problem || saving) return
    setSaving(true)
    setError(null)
    try {
      const r = await api.post<{ message?: string }>(`/production/transfers/${transferId}/trims/settle`, {
        lines: open.filter((t) => taking(t) > 0).map((t) => ({ trimId: t.id, used: num(t.id, 'used'), returned: num(t.id, 'returned'), damaged: num(t.id, 'damaged'), short: num(t.id, 'short') })),
        reason: reason.trim() || null,
        theirChallanNo: outside ? theirChallanNo.trim() || null : null,
      })
      onSaved(r.message ?? 'Trims settled.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not settle the trims.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      primaryInHeader={false}
      icon={PackageCheck}
      title="Settle trims"
      subtitle={`${card} · ${contractor ?? 'contractor'}`}
      width="max-w-3xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Settle
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={problem && any ? <span className="warn-text">{problem}</span> : 'Returned trims go back into the store at the rate they went out at.'}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={PackageCheck} title="What became of them">
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-muted-foreground border-border border-b text-left text-xs">
                <th className="px-2 py-1.5 font-medium">Item</th>
                <th className="px-2 py-1.5 text-right font-medium">With them</th>
                {KEYS.map((k) => (
                  <th key={k} className={`w-24 px-2 py-1.5 text-right font-medium ${k === 'damaged' || k === 'short' ? 'warn-text' : ''}`}>
                    {WORDS[k]}
                  </th>
                ))}
                <th className="px-2 py-1.5 text-right font-medium">Left with them</th>
              </tr>
            </thead>
            <tbody>
              {open.map((t) => {
                const bad = taking(t) > t.withContractor + 1e-9
                return (
                  <tr key={t.id} className="border-border h-10 border-b last:border-b-0">
                    <td className="px-2 py-1">
                      {t.name} <span className="text-muted-foreground text-xs">{t.code}</span>
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {t.withContractor} {t.unit ?? ''}
                    </td>
                    {KEYS.map((k) => (
                      <td key={k} className="px-2 py-1 text-right">
                        <StepInput
                          wheel={false}
                          decimals={t.places > 0}
                          className={`form-input ml-auto h-8 w-20 text-right tabular-nums ${bad ? 'border-red-500' : ''}`}
                          value={v[t.id]?.[k] ?? ''}
                          onValueChange={(x) => setV((s) => ({ ...s, [t.id]: { ...s[t.id], [k]: x } }))}
                          aria-label={`${t.name} ${WORDS[k]}`}
                        />
                      </td>
                    ))}
                    <td className={`px-2 py-1 text-right tabular-nums ${bad ? 'text-red-400' : ''}`}>{r3(t.withContractor - taking(t))}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {outside && (
          <label className="mt-3 block">
            <span className="form-label">Their challan no.</span>
            <input className="form-input" value={theirChallanNo} maxLength={60} placeholder="The unit's challan the trims came back on" onChange={(e) => setTheirChallanNo(e.target.value)} />
            <span className="text-muted-foreground mt-1 block text-[11px]">For ITC-04: trims returned unused, or damaged or short, are declared against it.</span>
          </label>
        )}
        <label className="mt-3 block">
          <span className="form-label">Note</span>
          <input className="form-input" value={reason} maxLength={300} placeholder="Optional" onChange={(e) => setReason(e.target.value)} />
        </label>
      </Section>
    </FormFrame>
  )
}
