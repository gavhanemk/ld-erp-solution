'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { customerFormFields } from '@/components/masters/customerFormFields'
import type { CustomerOption } from './CustomerPanel'

/**
 * The Customer master's own form over a quotation or sales order (9 Dec 2026,
 * the owner): "+ Add new customer" in the Customer box, or "Edit customer
 * details" under it. It saves to Masters → Customers, and the form behind gets
 * the customer back as saved, so its addresses, credit and GST follow.
 */
export function CustomerMasterDialog({
  editId,
  typed,
  onClose,
  onDone,
}: {
  /** The customer to change; none to add one. */
  editId?: string | null
  /** What was typed in the Customer box: the new customer's name. */
  typed?: string
  onClose: () => void
  onDone: (customer: CustomerOption) => void
}) {
  const [record, setRecord] = useState<(CustomerOption & Record<string, unknown>) | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  // Editing: the customer as the master has them now, every field.
  useEffect(() => {
    if (!editId) return
    let alive = true
    api
      .get<{ data: CustomerOption & Record<string, unknown> }>(`/masters/customers/${editId}`)
      .then((res) => alive && setRecord(res.data))
      .catch(() => alive && setProblem('Could not open the customer. Try again.'))
    return () => {
      alive = false
    }
  }, [editId])

  if (editId && !record) {
    return problem ? (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40" onClick={onClose}>
        <p className="rounded-lg bg-card px-4 py-3 text-sm text-red-400">{problem}</p>
      </div>
    ) : null
  }

  return (
    <MasterFormDialog<CustomerOption & Record<string, unknown>>
      open
      stacked
      onClose={onClose}
      resource="customers"
      fields={customerFormFields}
      record={editId ? record : null}
      title="Customer"
      columns={4}
      initialValues={typed ? { name: typed } : undefined}
      onCreated={(row) => onDone(row)}
      onSaved={() => {
        // A change: read it back as saved, so the form behind shows the new details.
        if (!editId) return
        void api
          .get<{ data: CustomerOption }>(`/masters/customers/${editId}`)
          .then((res) => onDone(res.data))
          .catch(() => {})
      }}
    />
  )
}
