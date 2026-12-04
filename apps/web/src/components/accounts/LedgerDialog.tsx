'use client'

import { useEffect, useMemo, useState } from 'react'
import { BookPlus, FileText, Info, Loader2, NotebookPen, Save, Tag } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { NATURE_LABEL, r2, type Group, type Ledger } from './books'

/**
 * A ledger made or changed by hand: its group, its opening balance on the
 * day the books start, and whether its bills are kept one by one. An income
 * or expense ledger also has a usual brand and department, which its lines
 * take whenever their document says nothing more particular.
 *
 * A party's ledger is named after its customer, supplier, broker or bank and
 * switched on and off with it, so those two are shown but not offered here.
 */
export function LedgerDialog({
  ledger,
  groups,
  booksStart,
  onClose,
  onSaved,
}: {
  /** The ledger to change, or null for a new one; undefined keeps the window shut. */
  ledger: Ledger | null | undefined
  groups: Group[]
  booksStart: string | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const open = ledger !== undefined
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState('')
  const [opening, setOpening] = useState('')
  const [side, setSide] = useState<'DR' | 'CR'>('DR')
  const [billWise, setBillWise] = useState(false)
  const [pan, setPan] = useState('')
  const [gstin, setGstin] = useState('')
  const [notes, setNotes] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [costCentreId, setCostCentreId] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [centres, setCentres] = useState<Array<{ id: string; name: string; isActive: boolean; brand?: { type?: string } | null }>>([])
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  useEffect(() => {
    if (!open) return
    setError(null)
    setName(ledger?.name ?? '')
    setGroupId(ledger?.groupId ?? '')
    const ob = ledger?.openingBalance ?? 0
    setOpening(ob ? String(Math.abs(ob)) : '')
    setSide(ob < 0 ? 'CR' : 'DR')
    setBillWise(ledger?.billWise ?? false)
    setPan(ledger?.pan ?? '')
    setGstin(ledger?.gstin ?? '')
    setNotes(ledger?.notes ?? '')
    setIsActive(ledger?.isActive ?? true)
    setCostCentreId(ledger?.costCentre?.id ?? '')
    setDepartmentId(ledger?.department?.id ?? '')
  }, [open, ledger])

  // The brands and departments a usual one may be picked from.
  useEffect(() => {
    if (!open) return
    let gone = false
    void Promise.all([
      api.get<{ data: Array<{ id: string; name: string; isActive: boolean; brand?: { type?: string } | null }> }>('/accounts/cost-centres'),
      api.get<{ data: Array<{ id: string; name: string; isActive?: boolean }> }>('/masters/departments?limit=200&active=true&sort=name&order=asc'),
    ])
      .then(([c, d]) => {
        if (gone) return
        setCentres(c.data.filter((x) => x.isActive && x.brand?.type !== 'CUSTOM'))
        setDepartments(d.data.filter((x) => x.isActive !== false))
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [open])

  const party = !!ledger?.partyType
  const group = groups.find((g) => g.id === groupId)
  // Only an income or expense ledger carries a brand or a department.
  const pl = group?.nature === 'INCOME' || group?.nature === 'EXPENSE'
  // A ledger that stands for a party or that the posting rules use keeps its nature.
  const fixedNature = ledger && (ledger.partyType || ledger.systemKey) ? ledger.nature : null
  const groupOptions = useMemo(() => {
    const byParent = new Map<string | null, Group[]>()
    for (const g of groups) byParent.set(g.parentId, [...(byParent.get(g.parentId) ?? []), g])
    const out: Array<{ g: Group; depth: number }> = []
    const walk = (parent: string | null, depth: number) => {
      for (const g of (byParent.get(parent) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))) {
        out.push({ g, depth })
        walk(g.id, depth + 1)
      }
    }
    walk(null, 0)
    return out.filter((o) => !fixedNature || o.g.nature === fixedNature)
  }, [groups, fixedNature])

  if (!open || !mounted) return null

  const save = async () => {
    if (!party && name.trim().length < 2) return setError('Give the ledger a name')
    if (!groupId) return setError('Say which group it belongs to')
    setSaving(true)
    setError(null)
    const amount = r2(Number(opening) || 0)
    const body: Record<string, unknown> = {
      groupId,
      openingBalance: side === 'CR' ? -amount : amount,
      billWise,
      pan: pan.trim() || null,
      gstin: gstin.trim() || null,
      notes: notes.trim() || null,
      costCentreId: pl ? costCentreId || null : null,
      departmentId: pl ? departmentId || null : null,
    }
    if (!party) {
      body.name = name.trim()
      body.isActive = isActive
    }
    try {
      if (ledger) await api.patch(`/accounts/ledgers/${ledger.id}`, body)
      else await api.post('/accounts/ledgers', body)
      onSaved(ledger ? `${party ? ledger.name : name.trim()} saved` : `Ledger ${name.trim()} made`)
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save the ledger.'))
    } finally {
      setSaving(false)
    }
  }

  // The frame and sections every form wears (3 Dec 2026), the New Item form's:
  // title bar, the boxes in titled cards two across, Cancel and Save in a footer.
  return (
    <FormFrame
      icon={BookPlus}
      title={ledger ? ledger.name : 'New ledger'}
      subtitle="Nothing is saved until you press Save"
      width="max-w-3xl"
      error={error}
      busy={saving}
      onClose={onClose}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save ledger
        </button>
      }
    >
      {party && (
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={13} className="mt-px shrink-0" />
          This is the ledger of {ledger?.partyLabel?.toLowerCase()} {ledger?.partyCode ?? ledger?.name}. Its name and whether it is in use follow that record; rename or switch it off there.
        </p>
      )}
      {ledger?.systemKey && (
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={13} className="mt-px shrink-0" />
          The automatic postings use this ledger. It can be renamed and moved to another {NATURE_LABEL[ledger.nature].toLowerCase()} group, but not switched off.
        </p>
      )}

      <Section icon={BookPlus} title="Ledger">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label className="form-label" htmlFor="led-name">
              Name<span className="text-destructive ml-0.5">*</span>
            </label>
            <input id="led-name" className="form-input" maxLength={80} value={name} disabled={party} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="min-w-0">
            <label className="form-label" htmlFor="led-group">
              Under group<span className="text-destructive ml-0.5">*</span>
            </label>
            <SmartSelect id="led-group" className="form-input" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">Choose a group</option>
              {groupOptions.map(({ g, depth }) => (
                <option key={g.id} value={g.id} data-sub={NATURE_LABEL[g.nature]}>
                  {`${'— '.repeat(depth)}${g.name}`}
                </option>
              ))}
            </SmartSelect>
            {group && <p className="form-help">{group.nature === 'INCOME' || group.nature === 'EXPENSE' ? 'Shows in profit and loss' : 'Shows on the balance sheet'}</p>}
          </div>
          <div className="min-w-0">
            <label className="form-label" htmlFor="led-opening">
              Opening balance{booksStart ? ` on ${booksStart.split('-').reverse().join('-')}` : ''}
            </label>
            <div className="flex gap-2">
              <StepInput id="led-opening" decimals className="form-input flex-1 text-right tabular-nums" value={opening} placeholder="0.00" onValueChange={setOpening} />
              <SmartSelect className="form-input w-24" value={side} onChange={(e) => setSide(e.target.value as 'DR' | 'CR')} aria-label="Debit or credit">
                <option value="DR">Dr</option>
                <option value="CR">Cr</option>
              </SmartSelect>
            </div>
            <p className="form-help">As the old books showed it the day before the books start here.</p>
          </div>
          <label className="flex items-start gap-2 self-center text-sm">
            <input type="checkbox" className="mt-0.5" checked={billWise} onChange={(e) => setBillWise(e.target.checked)} />
            <span>
              Keep bills one by one
              <span className="text-muted-foreground block text-xs">For a party: each payment says which bills it settles, and outstanding is listed bill by bill.</span>
            </span>
          </label>
        </div>
      </Section>

      {pl && (
        <Section icon={Tag} title="Brand and department">
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="form-label" htmlFor="led-brand">
                Usual brand
              </label>
              <SmartSelect id="led-brand" className="form-input" value={costCentreId} onChange={(e) => setCostCentreId(e.target.value)}>
                <option value="">None (shared, or as the document says)</option>
                {centres.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </SmartSelect>
            </div>
            <div className="min-w-0">
              <label className="form-label" htmlFor="led-dept">
                Usual department
              </label>
              <SmartSelect id="led-dept" className="form-input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">None</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </SmartSelect>
            </div>
          </div>
          <p className="form-help">
            A line on this ledger takes these when its document says nothing more particular — an order’s brand or an indent’s department comes first. Office rent: Administration; VHAGAR advertising: VHAGAR.
          </p>
        </Section>
      )}

      {!party && (
        <Section icon={FileText} title="Tax details">
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="form-label" htmlFor="led-pan">
                PAN
              </label>
              <input id="led-pan" className="form-input font-mono uppercase" maxLength={10} value={pan} onChange={(e) => setPan(e.target.value)} />
            </div>
            <div className="min-w-0">
              <label className="form-label" htmlFor="led-gstin">
                GSTIN
              </label>
              <input id="led-gstin" className="form-input font-mono uppercase" maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value)} />
            </div>
          </div>
        </Section>
      )}

      <Section icon={NotebookPen} title="Notes">
        <label className="form-label sr-only" htmlFor="led-notes">
          Notes
        </label>
        <textarea id="led-notes" className="form-input min-h-[56px]" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        {!party && ledger && !ledger.systemKey && (
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            In use
          </label>
        )}
      </Section>
    </FormFrame>
  )
}
