'use client'

import { useEffect, useState } from 'react'
import { can, masterResource } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { transporterFormFields } from '@/components/masters/transporterFormFields'

/*
 * The Transporter box (Masters → Transporters, owner 15 Dec 2026), as Send out and Job Work In have it: picked from
 * the master, a new name typed added to it there and then, or — for someone who may not add to the master — kept on
 * this document as typed. Empty is our own vehicle, or none. The value is the transporter's name, as the document
 * keeps it. (Owner, 2 Jan 2027: "make transport field a dropdown like we have in other modules".)
 */

/** The choice for a name typed, not in Masters → Transporters. */
const TYPED = '__typed__'
type Transporter = { id: string; name: string; code?: string | null; isActive?: boolean }

export function TransporterSelect({ value, onChange, className = 'form-input', disabled }: { value: string; onChange: (name: string) => void; className?: string; disabled?: boolean }) {
  const [rows, setRows] = useState<Transporter[]>([])
  const [adding, setAdding] = useState<string | null>(null)
  useEffect(() => {
    masterResource<Transporter>('transporters')
      .list({ limit: 500, active: true })
      .then((r) => setRows(r.data))
      .catch(() => setRows([]))
  }, [])
  const pick = rows.find((t) => t.name.toLowerCase() === value.trim().toLowerCase())?.id ?? (value.trim() ? TYPED : '')

  return (
    <>
      <SmartSelect
        className={className}
        value={pick}
        onChange={(e) => {
          const id = e.target.value
          if (id === TYPED) return
          onChange(id ? (rows.find((t) => t.id === id)?.name ?? '') : '')
        }}
        onCreate={(typed) => (can('masters', 'create') ? setAdding(typed) : onChange(typed.trim()))}
        createNoun="transporter"
        disabled={disabled}
        aria-label="Transporter"
      >
        <option value="">Own vehicle / none</option>
        {pick === TYPED && (
          <option value={TYPED} data-sub="As typed, not in Masters → Transporters">
            {value}
          </option>
        )}
        {rows.map((t) => (
          <option key={t.id} value={t.id} data-sub={t.code || undefined}>
            {t.name}
          </option>
        ))}
      </SmartSelect>
      {/* A transporter not in the list, added to Masters → Transporters as typed, and picked. */}
      <MasterFormDialog<Transporter>
        open={adding !== null}
        onClose={() => setAdding(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          if (row.isActive === false) return
          setRows((prev) => [...prev.filter((t) => t.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)))
          onChange(row.name)
        }}
        resource="transporters"
        fields={transporterFormFields}
        initialValues={adding ? { name: adding } : undefined}
        title="Transporter"
        stacked
      />
    </>
  )
}
