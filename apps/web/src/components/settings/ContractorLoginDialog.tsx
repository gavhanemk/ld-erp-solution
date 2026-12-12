'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { KeyRound, Loader2, Smartphone } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { SettingsUser } from '@/lib/settingsApi'

/*
 * A contractor's own login (docs/16 §5.2): the contractor from the master, the
 * phone they sign in with, and a PIN. They sign in on a phone and see only
 * their own work. Giving a new PIN here also unlocks a login locked by wrong
 * PINs. Opened from Settings → People.
 */

type Contractor = { id: string; code: string; name: string; phone: string | null }

export function ContractorLoginDialog({
  user,
  onClose,
  onSaved,
}: {
  /** The login to change; empty to give a contractor a new one. */
  user: SettingsUser | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [contractors, setContractors] = useState<Contractor[]>([])
  const [contractorId, setContractorId] = useState(user?.contractorId ?? '')
  const [phone, setPhone] = useState(user?.phone ?? '')
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [pinLength, setPinLength] = useState(6)
  const [countryCode, setCountryCode] = useState<string | null | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Every contractor, not the first page: one past it could not be picked, nor shown on its own login.
    fetchEveryPage<Contractor>((p) => `/masters/contractors?limit=200&page=${p}&active=true&sort=name&order=asc`)
      .then((r) => setContractors(r.rows))
      .catch(() => setContractors([]))
    api
      .get<{ data: Record<string, unknown> }>('/settings/preferences')
      .then((r) => setPinLength(Number(r.data.contractorPinLength ?? 6)))
      .catch(() => {})
    api
      .get<{ data: { phoneCountryCode: string | null } }>('/settings/company')
      .then((r) => setCountryCode(r.data.phoneCountryCode ?? null))
      .catch(() => setCountryCode(null))
  }, [])

  const contractor = contractors.find((c) => c.id === contractorId)
  // The contractor's phone from the master, when nothing is typed yet.
  useEffect(() => {
    if (!user && contractor?.phone && !phone) setPhone(contractor.phone)
  }, [contractor, user, phone])

  const problems = [
    !contractorId ? 'Pick the contractor.' : null,
    !phone.trim() ? 'Enter the phone they sign in with.' : null,
    pin.length !== pinLength ? `The PIN is ${pinLength} numbers.` : null,
    pin && again !== pin ? 'The two PINs are not the same.' : null,
    countryCode === null ? 'Set the default country code in Settings → Company first.' : null,
  ].filter((x): x is string => !!x)

  const save = async () => {
    if (problems.length) {
      setError(problems[0])
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>('/settings/users/contractor-login', { contractorId, phone, pin })
      onSaved(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the login.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Smartphone}
      title={user ? `Phone and PIN · ${user.name}` : 'Contractor login'}
      subtitle="Signs in on a phone with the phone number and a PIN, and sees only their own work"
      width="max-w-lg"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <KeyRound size={15} />} {user ? 'Save the new PIN' : 'Give them a login'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={problems.length ? <span className="warn-text">{problems[0]}</span> : 'The PIN is shown only here: tell it to them in person.'}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <div className="space-y-4">
        <label className="block">
          <span className="form-label">Contractor</span>
          <SmartSelect className="form-input" value={contractorId} onChange={(e) => setContractorId(e.target.value)} disabled={!!user} aria-label="Contractor">
            <option value="">Pick from the Contractors master…</option>
            {contractors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} {c.name}
              </option>
            ))}
          </SmartSelect>
          {!contractors.length && (
            <span className="text-muted-foreground mt-1 block text-xs">
              No contractors yet:{' '}
              <Link href="/masters/contractors" className="text-primary font-semibold hover:underline">
                add them in Masters → Routing Masters → Contractors
              </Link>
              .
            </span>
          )}
        </label>
        <label className="block">
          <span className="form-label">Phone they sign in with</span>
          <input className="form-input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" aria-label="Phone" />
          <span className="text-muted-foreground mt-1 block text-xs">
            {countryCode ? `Without a country code it is read as ${countryCode}.` : countryCode === null ? 'The default country code is not set: Settings → Company.' : ''}
          </span>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="form-label">PIN ({pinLength} numbers)</span>
            <input
              className="form-input text-center font-mono text-lg tracking-[0.3em]"
              inputMode="numeric"
              maxLength={pinLength}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              autoComplete="off"
              aria-label="PIN"
            />
          </label>
          <label className="block">
            <span className="form-label">The PIN again</span>
            <input
              className="form-input text-center font-mono text-lg tracking-[0.3em]"
              inputMode="numeric"
              maxLength={pinLength}
              value={again}
              onChange={(e) => setAgain(e.target.value.replace(/\D/g, ''))}
              autoComplete="off"
              aria-label="PIN again"
            />
          </label>
        </div>
        <p className="text-muted-foreground text-xs">No repeated or running numbers (111111, 123456). A new PIN unlocks a login locked by wrong PINs.</p>
      </div>
    </FormFrame>
  )
}
