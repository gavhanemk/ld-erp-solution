import type { FormField } from './MasterFormDialog'

/*
 * The Customer form: Masters → Customers, and the same form opened from a
 * sales quotation or order to add or change a customer without leaving it
 * (9 Dec 2026, the owner).
 *
 * Four across, so a customer fits on one screen: who they are and how to
 * reach them, then both addresses side by side with city, state, PIN and the
 * delivery state on one row, then credit and bank on two full rows ending
 * with notes beside the blacklist tick. Hints sit in the boxes rather than
 * under them.
 */
export const customerFormFields: FormField[] = [
  { name: 'code', label: 'Customer Code', generated: true, section: 'Identity & Contact' },
  {
    name: 'name',
    label: 'Customer Name',
    required: true,
    placeholder: 'Rajan Traders',
    section: 'Identity & Contact',
    span: 2,
  },
  {
    name: 'type',
    label: 'Type',
    type: 'select',
    required: true,
    section: 'Identity & Contact',
    options: [
      { value: 'DOMESTIC', label: 'Domestic' },
      { value: 'EXPORT', label: 'Export' },
      { value: 'JOB_WORK', label: 'Job Work' },
      { value: 'VHAGAR_DEALER', label: 'VHAGAR Dealer' },
    ],
  },
  {
    name: 'gstin',
    label: 'GSTIN',
    section: 'Identity & Contact',
    placeholder: '27AAACL1234M1Z5',
    uppercase: true,
    derives: { field: 'billingStateCode', from: (v) => (/^\d{2}/.test(v) ? v.slice(0, 2) : null) },
  },
  {
    name: 'billingStateCode',
    label: 'GST State Code',
    section: 'Identity & Contact',
    placeholder: '27 (from the GSTIN)',
  },
  { name: 'pan', label: 'PAN', section: 'Identity & Contact', placeholder: 'AAACL1234M', uppercase: true },
  { name: 'phone', label: 'Phone', section: 'Identity & Contact', placeholder: '+91 98765 43210' },
  { name: 'email', label: 'Email', section: 'Identity & Contact', placeholder: 'accounts@example.com' },
  { name: 'billingAddress', label: 'Billing Address', type: 'textarea', section: 'Address', span: 2, rows: 1 },
  { name: 'shippingAddress', label: 'Shipping Address', type: 'textarea', section: 'Address', span: 2, rows: 1 },
  { name: 'billingCity', label: 'City', section: 'Address', placeholder: 'Surat' },
  { name: 'billingState', label: 'State', section: 'Address', placeholder: 'Gujarat' },
  { name: 'billingPincode', label: 'PIN Code', section: 'Address', placeholder: '395010' },
  {
    name: 'shippingStateCode',
    label: 'Delivery State Code',
    section: 'Address',
    placeholder: 'Only if another state',
  },
  {
    name: 'creditLimit',
    label: 'Credit Limit (₹)',
    type: 'number',
    section: 'Credit, Bank & Notes',
    placeholder: '500000',
  },
  { name: 'creditDays', label: 'Credit Days', type: 'number', max: 365, section: 'Credit, Bank & Notes', placeholder: '30' },
  {
    name: 'paymentTerms',
    label: 'Payment Terms',
    section: 'Credit, Bank & Notes',
    placeholder: '30 days from invoice',
  },
  { name: 'bankName', label: 'Bank Name', section: 'Credit, Bank & Notes' },
  { name: 'bankAccount', label: 'Account Number', section: 'Credit, Bank & Notes' },
  { name: 'bankIFSC', label: 'IFSC Code', section: 'Credit, Bank & Notes', placeholder: 'HDFC0001234', uppercase: true },
  { name: 'notes', label: 'Notes', type: 'textarea', section: 'Credit, Bank & Notes', span: 1, rows: 1 },
  {
    name: 'isBlacklisted',
    label: 'Blacklisted',
    type: 'checkbox',
    placeholder: 'Block new orders',
    section: 'Credit, Bank & Notes',
  },
  { name: 'isActive', label: 'Active', type: 'checkbox', placeholder: 'Available for new orders', section: 'Credit, Bank & Notes' },
]
