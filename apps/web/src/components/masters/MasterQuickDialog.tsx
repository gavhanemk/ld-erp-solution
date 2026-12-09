'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { MasterFormDialog, type FormField } from './MasterFormDialog'

/**
 * A master's own form over another form (9 Dec 2026, the owner): "+ Add new"
 * in a box that picks from the master, or "Edit … details" under it — a
 * customer, an agent or a salesperson on a quotation or sales order. It saves
 * to the master, and the form behind gets the record back as saved, so what
 * it fills from the record follows.
 */
export function MasterQuickDialog<T extends { id: string }>({
  resource,
  fields,
  title,
  columns = 4,
  wide = false,
  editId,
  typed,
  typedField = 'name',
  onClose,
  onDone,
}: {
  /** The master's API resource: "customers", "brokers", "salespersons". */
  resource: string
  fields: FormField[]
  title: string
  columns?: 3 | 4
  wide?: boolean
  /** The record to change; none to add one. */
  editId?: string | null
  /** What was typed in the box: the new record's name. */
  typed?: string
  typedField?: string
  onClose: () => void
  onDone: (row: T) => void
}) {
  const [record, setRecord] = useState<(T & Record<string, unknown>) | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  // Editing: the record as the master has it now, every field.
  useEffect(() => {
    if (!editId) return
    let alive = true
    api
      .get<{ data: T & Record<string, unknown> }>(`/masters/${resource}/${editId}`)
      .then((res) => alive && setRecord(res.data))
      .catch(() => alive && setProblem(`Could not open the ${title.toLowerCase()}. Try again.`))
    return () => {
      alive = false
    }
  }, [editId, resource, title])

  if (editId && !record) {
    return problem ? (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40" onClick={onClose}>
        <p className="rounded-lg bg-card px-4 py-3 text-sm text-red-400">{problem}</p>
      </div>
    ) : null
  }

  return (
    <MasterFormDialog<T & Record<string, unknown>>
      open
      stacked
      onClose={onClose}
      resource={resource}
      fields={fields}
      record={editId ? record : null}
      title={title}
      columns={columns}
      wide={wide}
      initialValues={typed ? { [typedField]: typed } : undefined}
      onCreated={(row) => onDone(row)}
      onSaved={() => {
        // A change: read it back as saved, so the form behind shows the new details.
        if (!editId) return
        void api
          .get<{ data: T }>(`/masters/${resource}/${editId}`)
          .then((res) => onDone(res.data))
          .catch(() => {})
      }}
    />
  )
}
