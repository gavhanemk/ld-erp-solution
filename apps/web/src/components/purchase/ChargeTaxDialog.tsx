'use client'

import { useEffect, useId, useState } from 'react'
import { AlertCircle, Percent, Receipt } from 'lucide-react'
import type { ChargeTaxCategory, ChargeTaxSnapshot } from '@ld-erp/shared'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from './Section'
import type { HsnOption } from './TaxBreakdown'
import { configFromDraft, draftFromConfig, taxDraftProblem, type ChargeTaxDraft } from './chargeRules'

const MODES: { value: ChargeTaxDraft['mode']; label: string; hint: string }[] = [
  { value: 'INHERIT', label: 'Follow the goods', hint: 'Taxed at the goods’ own rate — freight on the supplier’s own bill' },
  { value: 'HSN', label: 'HSN / SAC code', hint: 'The rate of a service code, e.g. a transporter’s SAC' },
  { value: 'MANUAL', label: 'A rate I set', hint: 'Type the GST %' },
  { value: 'NONE', label: 'No GST', hint: 'Exempt, nil-rated or outside GST' },
]
const CATEGORIES: { value: ChargeTaxCategory; label: string }[] = [
  { value: 'TAXABLE', label: 'Taxable' },
  { value: 'EXEMPT', label: 'Exempt' },
  { value: 'NIL_RATED', label: 'Nil-rated' },
  { value: 'NON_GST', label: 'Non-GST' },
]
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * Changing one charge's tax on one document — a deliberate step, offered only
 * to users allowed to make it (the server refuses anyone else).
 *
 * Nothing on the charge changes until Apply. The draft is made afresh from
 * the charge each time the window opens, so a half-made choice is never left
 * lying in view while the charge is priced at something else.
 */
export function ChargeTaxDialog({
  open,
  name,
  config,
  hsnOptions,
  canReset,
  preview,
  onApply,
  onReset,
  onClose,
}: {
  open: boolean
  name: string
  config: ChargeTaxSnapshot
  hsnOptions: HsnOption[]
  /** A change made in this form and not yet saved can be undone. */
  canReset: boolean
  preview: (c: ChargeTaxSnapshot) => { rate: string; tax: number }
  onApply: (c: ChargeTaxSnapshot) => void
  onReset: () => void
  onClose: () => void
}) {
  const titleId = useId()
  const [draft, setDraft] = useState<ChargeTaxDraft>(() => draftFromConfig(config))
  const [tried, setTried] = useState(false)
  useEffect(() => {
    if (!open) return
    setDraft(draftFromConfig(config))
    setTried(false)
    // Only on opening: the draft must not follow the charge while it is being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  if (!open) return null

  const set = (patch: Partial<ChargeTaxDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const problem = taxDraftProblem(draft)
  const next = configFromDraft(config, draft, hsnOptions)
  const shown = draft.mode === 'HSN' && !draft.hsnCodeId ? null : preview(next)

  // The frame and sections every form wears (3 Dec 2026), the New Item form's.
  // Opened over the order or bill form, so a layer above it.
  return (
    <FormFrame
      layer="z-[60]"
      icon={Receipt}
      title={`Change tax on ${name}`}
      subtitle="This document only. Masters → Charges is not changed."
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          {canReset && (
            <button type="button" className="btn-ghost mr-auto text-xs" onClick={onReset}>
              Undo this change
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </>
      }
      primary={
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            setTried(true)
            if (!problem) onApply(next)
          }}
        >
          Apply
        </button>
      }
    >
      <Section icon={Receipt} title="GST from">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby={titleId}>
          <span id={titleId} className="sr-only">
            GST from
          </span>
          {MODES.map((m) => (
            <label
              key={m.value}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 ${
                draft.mode === m.value ? 'border-primary/50 bg-primary/5' : 'border-border'
              }`}
            >
              <input
                type="radio"
                name={`${titleId}-mode`}
                className="mt-0.5"
                checked={draft.mode === m.value}
                onChange={() =>
                    set({
                      mode: m.value,
                      // Nothing is chosen for the person: a code is picked, and a
                      // charge without GST is classed, by them — never defaulted.
                      hsnCodeId: m.value === 'HSN' ? draft.hsnCodeId : null,
                      taxCategory:
                        m.value === 'NONE'
                          ? draft.taxCategory === 'TAXABLE'
                            ? 'UNSPECIFIED'
                            : draft.taxCategory
                          : draft.mode === 'NONE'
                            ? 'UNSPECIFIED'
                            : draft.taxCategory,
                    })
                  }
              />
              <span>
                <span className="text-foreground block text-sm font-medium">{m.label}</span>
                <span className="text-muted-foreground block text-xs">{m.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section icon={Percent} title="Rate and classification">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          {draft.mode === 'HSN' && (
            <div className="min-w-0">
              <label className="form-label" htmlFor={`${titleId}-hsn`}>
                HSN / SAC code
              </label>
              <SmartSelect
                id={`${titleId}-hsn`}
                className="form-input w-full"
                value={draft.hsnCodeId ?? ''}
                onChange={(e) => set({ hsnCodeId: e.target.value || null })}
                aria-label="HSN / SAC code"
              >
                <option value="">Pick a code…</option>
                {hsnOptions.map((h) => (
                  <option key={h.id} value={h.id} data-sub={h.description}>
                    {h.code} · {Number(h.gstRate)}%
                  </option>
                ))}
              </SmartSelect>
            </div>
          )}

          {draft.mode === 'MANUAL' && (
            <div className="min-w-0">
              <label className="form-label" htmlFor={`${titleId}-rate`}>
                GST %
              </label>
              <StepInput
                id={`${titleId}-rate`}
                decimals
                max={100}
                className="form-input w-full text-right"
                value={String(draft.ownRate)}
                onValueChange={(v) => set({ ownRate: Number(v) || 0 })}
              />
            </div>
          )}

          {draft.mode !== 'NONE' && (
            <div className="min-w-0">
              <span className="form-label">The amount typed is</span>
              <div className="border-border flex h-[2.625rem] w-fit overflow-hidden rounded-lg border" role="group">
                {(['EXCLUSIVE', 'INCLUSIVE'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={draft.treatment === t}
                    onClick={() => set({ treatment: t })}
                    className={`px-4 text-sm font-medium ${
                      draft.treatment === t
                        ? 'bg-primary/15 text-primary'
                        : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
                    }`}
                  >
                    {t === 'EXCLUSIVE' ? 'Before GST' : 'GST included'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="min-w-0">
            <label className="form-label" htmlFor={`${titleId}-cat`}>
              Classification
            </label>
            <select
              id={`${titleId}-cat`}
              className="form-input"
              value={draft.taxCategory}
              onChange={(e) => set({ taxCategory: e.target.value as ChargeTaxCategory })}
            >
              {draft.taxCategory === 'UNSPECIFIED' && <option value="UNSPECIFIED">Choose…</option>}
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label className="form-label" htmlFor={`${titleId}-reason`}>
              Reason<span className="ml-0.5 text-red-500">*</span>
            </label>
            <input
              id={`${titleId}-reason`}
              className="form-input"
              placeholder="e.g. freight on the supplier’s own bill"
              value={draft.reason}
              onChange={(e) => set({ reason: e.target.value })}
            />
          </div>
        </div>

        <p className="border-border/60 bg-secondary/40 mt-3 rounded-lg border px-3 py-2 text-sm tabular-nums">
          {shown ? (
            <>
              New tax: <span className="text-foreground font-semibold">{shown.rate}</span> ·{' '}
              <span className="text-foreground font-semibold">₹{inr(shown.tax)}</span>
            </>
          ) : (
            'Pick a code to see the new tax.'
          )}
        </p>

        {tried && problem && (
          <p className="warn-text mt-2 flex items-start gap-1.5 text-xs" role="alert">
            <AlertCircle size={13} className="mt-px shrink-0" />
            {problem}
          </p>
        )}
      </Section>
    </FormFrame>
  )
}
