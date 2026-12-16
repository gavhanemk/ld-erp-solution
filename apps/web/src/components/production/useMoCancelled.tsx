'use client'

import { useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { DeleteOrderDialog, type DeleteChoice } from '@/components/purchase/DeleteOrderDialog'

interface CancelledMo {
  id: string
  moNumber: string
}

/**
 * A cancelled manufacturing order (owner, 16 Dec 2026): Undo cancel puts it
 * back as it was; Delete asks two ways in the window purchase orders use — to
 * the recycle bin (number kept) or permanently (number free when it was the
 * newest). The MO list and the MO window share it; the server decides what
 * may go and says why not.
 */
export function useMoCancelled(done: (message: string, what: 'undo' | 'delete') => void, failed: (message: string) => void) {
  const [deleting, setDeleting] = useState<CancelledMo | null>(null)
  const [busy, setBusy] = useState(false)

  const undo = async (mo: CancelledMo) => {
    if (!window.confirm(`Undo cancel on ${mo.moNumber}? It comes back as it was before it was cancelled.`)) return
    setBusy(true)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/undo-cancel`, {})
      done(res.message ?? `${mo.moNumber} is back.`, 'undo')
    } catch (err) {
      failed(err instanceof ApiError ? err.message : `Could not undo the cancel on ${mo.moNumber}.`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (mo: CancelledMo, choice: DeleteChoice) => {
    setDeleting(null)
    setBusy(true)
    try {
      const res = await api.delete<{ message?: string }>(`/production/orders/${mo.id}?mode=${choice}`)
      done(res.message ?? `${mo.moNumber} deleted.`, 'delete')
    } catch (err) {
      failed(err instanceof ApiError ? err.message : `Could not delete ${mo.moNumber}.`)
    } finally {
      setBusy(false)
    }
  }

  const dialog = deleting ? (
    <DeleteOrderDialog number={deleting.moNumber} kind="mo" onChoose={(choice) => void remove(deleting, choice)} onCancel={() => setDeleting(null)} />
  ) : null

  return { undo, askDelete: (mo: CancelledMo) => setDeleting(mo), busy, dialog }
}
