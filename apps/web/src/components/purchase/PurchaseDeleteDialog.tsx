'use client'

import { useEffect, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { isAdminRole, useAccess } from '@/lib/access'
import { ReasonDialog } from '@/components/ui/ReasonDialog'

export type DeleteTarget = {
  kind: 'bill' | 'expense' | 'payment' | 'return'
  id: string
  number: string
  /** A payment with no bill — an advance (Supplier Advances, 24 Dec 2026). It paid no bill, so none is owed again. */
  advance?: boolean
}

type BillCheck = {
  billNumber: string
  payments: Array<{ number: string; amount: number; status: string }>
  notes: string[]
  returns: string[]
  blockers: string[]
}

/** Delete is offered to Admin and Super Admin only; the server checks the same. */
export function useCanDeletePurchase() {
  const { role, superAdmin } = useAccess()
  return superAdmin || isAdminRole(role)
}

const money = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const PATH: Record<DeleteTarget['kind'], (id: string) => string> = {
  bill: (id) => `/purchase/bills/${id}`,
  expense: (id) => `/purchase/bills/${id}`,
  payment: (id) => `/purchase/payments/${id}`,
  return: (id) => `/purchase/returns/${id}`,
}

const WHAT: Record<DeleteTarget['kind'], string> = {
  bill: 'purchase bill',
  expense: 'expense',
  payment: 'payment',
  return: 'return challan',
}

const CONSEQUENCE: Record<DeleteTarget['kind'], string> = {
  bill: 'Its accounts entry is cancelled and the audit log keeps a full copy.',
  expense: 'Its accounts entry is cancelled and the audit log keeps a full copy.',
  payment: 'The bill it paid is owed again. Its accounts entry is cancelled and the audit log keeps a full copy.',
  return:
    'If it is still standing, its goods go back into stock first. Its accounts entry is cancelled and the audit log keeps a full copy.',
}

/** An advance paid no bill: deleting it takes it off what is held with the supplier instead. */
const ADVANCE_CONSEQUENCE =
  'It no longer counts as an advance with the supplier. Its accounts entry is cancelled and the audit log keeps a full copy.'

export function PurchaseDeleteDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: DeleteTarget | null
  onClose: () => void
  onDeleted: (message: string) => void
}) {
  const [check, setCheck] = useState<BillCheck | null>(null)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isBill = target?.kind === 'bill' || target?.kind === 'expense'

  useEffect(() => {
    setCheck(null)
    setError(null)
    if (!target || !(target.kind === 'bill' || target.kind === 'expense')) return
    let cancelled = false
    setChecking(true)
    api
      .get<{ data: BillCheck }>(`/purchase/bills/${target.id}/delete-check`)
      .then((res) => !cancelled && setCheck(res.data))
      .catch((err) => !cancelled && setError(err instanceof ApiError ? err.message : 'Could not check this bill.'))
      .finally(() => !cancelled && setChecking(false))
    return () => {
      cancelled = true
    }
  }, [target])

  if (!target) return null

  const blocked = Boolean(check?.blockers.length)

  const confirm = async (reason: string) => {
    if (blocked) {
      setError('Do the steps above first, then delete.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.delete<{ message?: string }>(PATH[target.kind](target.id), { reason: reason || undefined })
      onDeleted(res.message ?? `${target.number} deleted.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not delete ${target.number}.`)
    } finally {
      setBusy(false)
    }
  }

  const goesWith = check
    ? [
        ...check.payments.map(
          (p) => `Payment ${p.number} — ₹${money(p.amount)}${p.status === 'REVERSED' ? ' (reversed)' : ''}`
        ),
        ...check.notes.map((n) => `Note ${n}`),
        ...check.returns.map((r) => `Cancelled return ${r}`),
      ]
    : []

  return (
    <ReasonDialog
      title={`Delete ${target.number}?`}
      description={`This removes the ${WHAT[target.kind]} for good. It cannot be undone. ${
        target.kind === 'payment' && target.advance ? ADVANCE_CONSEQUENCE : CONSEQUENCE[target.kind]
      }`}
      confirmLabel={blocked ? 'Cannot delete yet' : 'Delete anyway'}
      cancelLabel="Keep it"
      danger
      minLength={0}
      placeholder="Why (optional) — kept in the audit log"
      busy={busy || checking}
      onConfirm={(r) => void confirm(r)}
      onCancel={onClose}
    >
      <div className="space-y-3 text-sm">
        {isBill && checking && <p className="text-muted-foreground">Checking what is linked to it…</p>}
        {goesWith.length > 0 && (
          <div>
            <p className="text-foreground font-medium">Also deleted with it:</p>
            <ul className="text-muted-foreground mt-1 list-disc pl-5">
              {goesWith.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </div>
        )}
        {blocked && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-red-400">
            <p className="font-medium">Do this first:</p>
            <ul className="mt-1 list-disc pl-5">
              {check!.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        )}
        {error && <p className="text-red-400">{error}</p>}
      </div>
    </ReasonDialog>
  )
}

