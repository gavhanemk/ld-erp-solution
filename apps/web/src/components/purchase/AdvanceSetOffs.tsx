'use client'

import { ArrowLeftRight, Wallet, X } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import { RowPanel } from '@/components/tables/RowPanel'
import { money } from '@/components/purchase/paymentFields'

/**
 * What Supplier Payments shows of advances (Supplier Advances Part A, 23 Dec
 * 2026), kept out of the page so the page only places them: the set-offs
 * under an advance's row on Payments made, and the advances still with
 * suppliers on Outstanding.
 */

/** One set-off of an advance, as GET /purchase/payments gives it on a payment with no bill. */
export interface AdvanceSetOff {
  id: string
  amount: string | number
  setOffDate: string
  note?: string | null
  invoice?: { id: string; billNumber: string; supplierInvoiceNo?: string | null } | null
  /** Set off against an old bill instead (Part B, 24 Dec 2026): that bill's number. */
  openingBillNo?: string | null
}

/** What a set-off was against, in words: the purchase bill's number, or "Old bill X"; null when neither is known. */
export function setOffAgainst(s: AdvanceSetOff): string | null {
  return s.invoice?.billNumber ?? (s.openingBillNo ? `Old bill ${s.openingBillNo}` : null)
}

/** What the "Against Bill" place says for an advance: what is left of it, or that nothing is. */
export function AdvanceBillText({ left, reversed }: { left: number; reversed: boolean }) {
  return (
    <>
      <span className="text-foreground">Advance</span>
      {!reversed && (
        <span className="text-muted-foreground tabular-nums"> · {left > 0 ? `₹${money(left)} left` : 'nothing left'}</span>
      )}
    </>
  )
}

/** What opens under an advance's row: the bills it was set off against, each one removable. */
export function AdvanceSetOffsPanel({
  paymentNumber,
  setOffs,
  onRemove,
  busy,
}: {
  paymentNumber: string
  setOffs: AdvanceSetOff[]
  onRemove: (s: AdvanceSetOff) => void
  busy: boolean
}) {
  const total = setOffs.reduce((sum, s) => sum + Number(s.amount), 0)
  return (
    // Held to a readable width: inside the wide, sideways-scrolling Payments made table a full-width
    // panel put Note and Remove off the screen.
    <div className="max-w-3xl">
      <RowPanel
        icon={ArrowLeftRight}
        title="Set off against"
        note={`${setOffs.length} ${setOffs.length === 1 ? 'bill' : 'bills'} · ₹${money(total)} of ${paymentNumber}`}
      >
        <table className="subtable w-full">
          <thead className="sticky top-0 z-10">
            <tr>
              <th>Bill No</th>
              <th>Amount</th>
              <th className="hidden sm:table-cell">Set Off On</th>
              <th className="hidden sm:table-cell">Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {setOffs.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.invoice ? (
                    <a
                      href={`/print/purchase-bill/${s.invoice.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono teal-ink whitespace-nowrap hover:underline"
                      title="Open this bill to print or save"
                    >
                      {s.invoice.billNumber}
                    </a>
                  ) : s.openingBillNo ? (
                    <span className="text-foreground whitespace-nowrap">
                      Old bill <span className="font-mono">{s.openingBillNo}</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                  {s.invoice?.supplierInvoiceNo && (
                    <span className="text-muted-foreground block whitespace-nowrap text-[10px] sm:ml-1.5 sm:inline">
                      Theirs: {s.invoice.supplierInvoiceNo}
                    </span>
                  )}
                  {/* On a phone the date and the note read here instead of in columns of their own. */}
                  <span className="text-muted-foreground block text-[10px] sm:hidden">
                    {formatDate(s.setOffDate)}
                    {s.note ? ` · ${s.note}` : ''}
                  </span>
                </td>
                <td className="whitespace-nowrap tabular-nums">₹{money(s.amount)}</td>
                <td className="hidden whitespace-nowrap sm:table-cell">{formatDate(s.setOffDate)}</td>
                <td className="hidden max-w-[16rem] truncate sm:table-cell" title={s.note ?? undefined}>
                  {s.note || <span className="text-muted-foreground">—</span>}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button
                    type="button"
                    className="btn-ghost h-6 px-1.5 text-[11px] text-red-400"
                    onClick={() => onRemove(s)}
                    disabled={busy}
                    title={`Undo this set-off: ${setOffAgainst(s) ?? 'the bill'} is owed ₹${money(s.amount)} again`}
                  >
                    <X size={12} /> Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </RowPanel>
    </div>
  )
}

/**
 * Outstanding: the suppliers who still have an advance with them, each with
 * a way to set it off against what they are owed. A slim line under the
 * summary — the bills, their columns and the figures above are untouched.
 */
export function AdvancesWithSuppliers({
  advances,
  onSetOff,
}: {
  advances: Array<{ supplierId: string; supplierName: string; left: number }>
  onSetOff: (supplierId: string) => void
}) {
  if (!advances.length) return null
  return (
    <div className="glass-card flex flex-wrap items-center gap-x-5 gap-y-1.5 px-3 py-2 text-xs">
      <span className="text-muted-foreground flex items-center gap-1.5">
        <Wallet size={13} className="shrink-0" />
        Advance with supplier
      </span>
      {advances.map((a) => (
        <span key={a.supplierId} className="flex min-w-0 items-center gap-1.5">
          <span className="text-foreground max-w-[16rem] truncate" title={a.supplierName}>
            {a.supplierName}
          </span>
          <span className="text-foreground font-semibold tabular-nums">₹{money(a.left)}</span>
          <button
            type="button"
            className="text-primary font-medium hover:underline"
            onClick={() => onSetOff(a.supplierId)}
            title={`Set ${a.supplierName}'s advance off against their bills`}
          >
            Set off
          </button>
        </span>
      ))}
    </div>
  )
}
