'use client'

import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { customerFormFields } from '@/components/masters/customerFormFields'
import type { CustomerOption } from './CustomerPanel'

/**
 * The Customer master's own form over a quotation or sales order (9 Dec 2026,
 * the owner): "+ Add new customer" in the Customer box, or "Edit customer
 * details" under it. It saves to Masters → Customers, and the form behind gets
 * the customer back as saved, so its addresses, credit and GST follow.
 */
export function CustomerMasterDialog(props: {
  /** The customer to change; none to add one. */
  editId?: string | null
  /** What was typed in the Customer box: the new customer's name. */
  typed?: string
  onClose: () => void
  onDone: (customer: CustomerOption) => void
}) {
  return <MasterQuickDialog<CustomerOption> resource="customers" fields={customerFormFields} title="Customer" columns={4} {...props} />
}
