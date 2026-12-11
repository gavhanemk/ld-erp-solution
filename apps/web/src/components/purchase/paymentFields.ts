/**
 * What the two supplier payment forms share: Record a Payment (one bill) and
 * Book Payment (several bills, 10 Dec 2026). One list of modes and one way of
 * naming an account, so the two forms cannot drift apart.
 */

export interface PaymentWarehouse {
  id: string
  name: string
  code: string
}

export interface PaymentBankAccount {
  id: string
  accountName: string
  bankName: string
  accountNumber: string
}

export const PAYMENT_MODES = [
  { value: 'NEFT', label: 'NEFT' },
  { value: 'RTGS', label: 'RTGS' },
  { value: 'UPI', label: 'UPI' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'PDC', label: 'Post-dated cheque' },
  { value: 'CASH', label: 'Cash' },
] as const

export const money = (v: string | number) =>
  Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Today, as the yyyy-mm-dd a date input wants, in local time rather than UTC. */
export function todayValue() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The last four digits are how anybody at the mill actually names an account. */
export function accountLabel(a: PaymentBankAccount) {
  const tail = a.accountNumber.slice(-4)
  return `${a.accountName} — ${a.bankName} ···${tail}`
}
