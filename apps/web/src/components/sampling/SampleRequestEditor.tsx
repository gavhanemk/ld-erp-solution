'use client'
import { useState } from 'react'
import { Building2, FileText, MessageSquareText, Pencil, UserCheck } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput } from '@/components/ui/SuggestInput'
import { Section } from '@/components/purchase/Section'
import { Field } from './SampleSpecEditor'
import { FORM_GRID_3 } from './spec/parts'
import { distinctValues } from './samplingFlow'
import type { Lookups, SampleRequest } from './types'

export interface RequestEdits {
  title: string
  customerId: string | null
  brandId: string
  buyerRef: string
  owner: string
  brief: string
  requiredAt: string | null
  // An emptied box is saved as nothing.
  buyerStyleRef: string
  season: string
  garmentCategory: string
  reason: string
}

/**
 * The tech-pack details asked for when a request is made and when it is
 * edited: the buyer's own style number, the season and the garment. Season
 * suggests what the Styles master already uses, so the same season is not
 * typed three ways; the garment is picked from the same Garment Type list as
 * the style form (16 Dec 2026). Once the request has its style, the style holds
 * season and garment: shown here, changed with Edit style.
 */
export function TechPackFields({
  lookups,
  value,
  onChange,
  fromStyle = null,
}: {
  lookups: Lookups
  value: { buyerStyleRef: string; season: string; garmentCategory: string }
  onChange: (key: 'buyerStyleRef' | 'season' | 'garmentCategory', text: string) => void
  fromStyle?: { code: string; season: string | null; category: string | null } | null
}) {
  const garments = lookups.garmentTypes ?? []
  const word = value.garmentCategory.trim()
  const unlisted = word && !garments.some((g) => g.toLowerCase() === word.toLowerCase())
  const styleNote = fromStyle ? `From style ${fromStyle.code}. Change them with Edit style.` : ''
  return (
    <>
      <Field label="Buyer style reference">
        <input
          className="form-input"
          maxLength={100}
          placeholder="e.g. BY-SS27-014"
          value={value.buyerStyleRef}
          onChange={(e) => onChange('buyerStyleRef', e.target.value)}
        />
      </Field>
      <Field label="Season" hint={styleNote || undefined}>
        {fromStyle ? (
          <input className="form-input" readOnly value={fromStyle.season ?? ''} placeholder="—" aria-label="Season, from the style" />
        ) : (
          <SuggestInput
            className="form-input"
            maxLength={50}
            placeholder="e.g. SS-27"
            value={value.season}
            onValueChange={(text) => onChange('season', text)}
            suggestions={distinctValues(lookups.styles.map((s) => s.season)).map((v) => ({
              value: v,
            }))}
          />
        )}
      </Field>
      <Field label="Garment category" hint={styleNote || undefined}>
        {fromStyle ? (
          <input className="form-input" readOnly value={fromStyle.category ?? ''} placeholder="—" aria-label="Garment category, from the style" />
        ) : (
          <SmartSelect
            className="form-input"
            value={value.garmentCategory}
            aria-label="Garment category"
            onChange={(e) => onChange('garmentCategory', e.target.value)}
          >
            <option value="">Pick the garment…</option>
            {/* A word from before the list, kept as it was until another is picked. */}
            {unlisted && <option value={word}>{`${word} (not in Dropdown Lists)`}</option>}
            {garments.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </SmartSelect>
        )}
      </Field>
    </>
  )
}
export function SampleRequestEditor({
  request,
  lookups,
  busy,
  error,
  close,
  save,
}: {
  request: SampleRequest
  lookups: Lookups
  busy: boolean
  error: string
  close: () => void
  save: (data: RequestEdits) => Promise<SampleRequest | null>
}) {
  const [draft, setDraft] = useState<RequestEdits>({
    title: request.title,
    customerId: request.customerId,
    brandId: request.brandId,
    buyerRef: request.buyerRef ?? '',
    owner: request.owner,
    brief: request.brief,
    requiredAt: request.requiredAt?.slice(0, 10) ?? null,
    buyerStyleRef: request.buyerStyleRef ?? '',
    // With a style, its own season and garment: what the request shows, and saves (16 Dec 2026).
    season: (request.style ? request.style.season : request.season) ?? '',
    garmentCategory: (request.style ? request.style.category : request.garmentCategory) ?? '',
    reason: '',
  })
  const set = <K extends keyof RequestEdits>(key: K, value: RequestEdits[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))
  const identityLocked = request.rounds.some((r) => r.state !== 'DRAFT')
  // A style belongs to one brand, so the brand waits until the style is off.
  const styleSelected = !!request.styleId || request.rounds.some((r) => !!r.specification.styleId)
  const brands = lookups.brands.some((b) => b.id === request.brandId)
    ? lookups.brands
    : [...lookups.brands, { id: request.brandId, name: request.brand.name }]
  const buyers =
    !request.customerId || lookups.customers.some((c) => c.id === request.customerId)
      ? lookups.customers
      : [
          ...lookups.customers,
          { id: request.customerId, name: request.customer?.name ?? 'Current buyer' },
        ]
  return (
    <FormFrame
      icon={Pencil}
      title="Edit request details"
      subtitle={`${request.number} · the changes and your reason are kept in the history`}
      busy={busy}
      error={error}
      onClose={close}
      primary={
        <button type="submit" form="edit-sample-request" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save request details'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={close} disabled={busy}>
          Cancel
        </button>
      }
    >
      <form
        id="edit-sample-request"
        onSubmit={async (e) => {
          e.preventDefault()
          const saved = await save(draft)
          if (saved) close()
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <Section icon={Building2} title="Buyer & request">
            <p className="text-muted-foreground mb-3 text-xs">
              {identityLocked
                ? 'Buyer and brand are locked because sampling has been released. Other request details can be updated until handover; released technical specifications stay frozen.'
                : styleSelected
                  ? 'Buyer and brand may be corrected before the first release. The brand stays while the request has a style: take the style off in Style for this sample first.'
                  : 'Buyer and brand may be corrected before the first release.'}
            </p>
            <div className={FORM_GRID_3}>
              <div className="md:col-span-2">
                <Field label="Request title" required>
                  <input
                    className="form-input"
                    required
                    maxLength={150}
                    value={draft.title}
                    onChange={(e) => set('title', e.target.value)}
                  />
                </Field>
              </div>
              <Field label="Brand" required>
                <SmartSelect
                  className="form-input"
                  disabled={identityLocked || styleSelected}
                  value={draft.brandId}
                  onChange={(e) => set('brandId', e.target.value)}
                >
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </SmartSelect>
              </Field>
              <Field label="Buyer">
                <SmartSelect
                  className="form-input"
                  disabled={identityLocked}
                  value={draft.customerId ?? ''}
                  onChange={(e) => set('customerId', e.target.value || null)}
                >
                  <option value="">Internal development</option>
                  {buyers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </SmartSelect>
              </Field>
              <Field label="Buyer reference">
                <input
                  className="form-input"
                  maxLength={150}
                  value={draft.buyerRef}
                  onChange={(e) => set('buyerRef', e.target.value)}
                />
              </Field>
            </div>
          </Section>
          <Section icon={FileText} title="From the tech pack">
            <div className={FORM_GRID_3}>
              <TechPackFields
                lookups={lookups}
                value={draft}
                onChange={(key, text) => set(key, text)}
                fromStyle={request.style}
              />
            </div>
          </Section>
          <Section icon={UserCheck} title="Owner & brief">
            <div className={FORM_GRID_3}>
              <Field label="Sampling owner" required>
                <input
                  className="form-input"
                  required
                  maxLength={100}
                  value={draft.owner}
                  onChange={(e) => set('owner', e.target.value)}
                />
              </Field>
              <Field label="Required by">
                <input
                  className="form-input"
                  type="date"
                  value={draft.requiredAt ?? ''}
                  onChange={(e) => set('requiredAt', e.target.value || null)}
                />
              </Field>
              <div className="col-span-full">
                <Field label="Buyer brief & design references" required>
                  <textarea
                    className="form-input"
                    required
                    maxLength={4000}
                    rows={4}
                    value={draft.brief}
                    onChange={(e) => set('brief', e.target.value)}
                  />
                </Field>
              </div>
            </div>
          </Section>
          <Section icon={MessageSquareText} title="Why it changes">
            <Field label="Reason for this change" required>
              <textarea
                className="form-input"
                required
                maxLength={500}
                rows={2}
                placeholder="e.g. Buyer sent a corrected brief on 1 Dec"
                value={draft.reason}
                onChange={(e) => set('reason', e.target.value)}
              />
            </Field>
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}
