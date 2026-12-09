'use client'

import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import { can } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { salespersonFormFields } from '@/components/masters/salespersonFormFields'

interface Salesperson {
  id: string
  code: string
  name: string
  phone: string | null
  isActive: boolean
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The Salesperson box of a quotation or sales order (9 Dec 2026, the owner):
 * picked from Masters → Salespersons, a new one added there without leaving
 * the form, and the picked one's details changed the same way. The document
 * keeps the name, as before; a name typed before the master is still shown.
 *
 * Three parts for the form to place: the box, the "Edit salesperson details"
 * line under it (the field's help, so the box's icon stays centred on it),
 * and the Salesperson form when it is open.
 */
export function useSalespersonPicker({
  open,
  id,
  value,
  onChange,
  className,
  placeholder,
}: {
  /** The form is open: the list is read each time it opens. */
  open: boolean
  id: string
  /** The salesperson's name, as the document keeps it. */
  value: string
  onChange: (name: string) => void
  className: string
  placeholder: string
}) {
  const [people, setPeople] = useState<Salesperson[]>([])
  const [form, setForm] = useState<{ editId?: string; typed?: string } | null>(null)

  useEffect(() => {
    if (!open) return
    let alive = true
    fetchEveryPage<Salesperson>((p) => `/masters/salespersons?active=true&limit=200&page=${p}`)
      .then((r) => alive && setPeople([...r.rows].sort((a, b) => a.name.localeCompare(b.name))))
      // Without the master the box still shows the name the document has.
      .catch(() => alive && setPeople([]))
    return () => {
      alive = false
    }
  }, [open])

  const picked = value.trim() ? people.find((p) => same(p.name, value)) : undefined
  // A name typed before the master (or of someone since switched off) stays on the document.
  const typedOnly = value.trim() && !picked ? value : ''

  return {
    select: (
      <SmartSelect
        id={id}
        className={className}
        value={picked?.name ?? value}
        onChange={(e) => onChange(e.target.value)}
        createNoun="salesperson"
        onCreate={can('masters', 'create') ? (typed) => setForm({ typed }) : undefined}
      >
        <option value="">{placeholder}</option>
        {typedOnly && (
          <option value={typedOnly} data-sub="Not in Masters → Salespersons">
            {typedOnly}
          </option>
        )}
        {people.map((p) => (
          <option key={p.id} value={p.name} data-sub={p.phone ?? p.code}>
            {p.name}
          </option>
        ))}
      </SmartSelect>
    ),
    editLink:
      picked && can('masters', 'edit') ? (
        <button
          type="button"
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          onClick={() => setForm({ editId: picked.id })}
        >
          <Pencil size={11} /> Edit salesperson details
        </button>
      ) : undefined,
    dialog: form ? (
      <MasterQuickDialog<Salesperson>
        resource="salespersons"
        fields={salespersonFormFields}
        title="Salesperson"
        columns={3}
        editId={form.editId}
        typed={form.typed}
        onClose={() => setForm(null)}
        onDone={(s) => {
          // Saved in Masters → Salespersons: in the list and on the document, by its name as saved.
          setPeople((list) => [...list.filter((x) => x.id !== s.id), s].sort((a, b) => a.name.localeCompare(b.name)))
          onChange(s.name)
        }}
      />
    ) : null,
  }
}
