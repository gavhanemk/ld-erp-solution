'use client'

import { createPortal } from 'react-dom'
import { Archive, Trash2 } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'

export type DeleteChoice = 'bin' | 'permanent'

/**
 * Delete, two ways (the user's rules, 27 Nov 2026), for a purchase or service
 * order that never went to the supplier — one window instead of deleting
 * twice, here and then again in the recycle bin. Purchase enquiries ask the
 * same question the same way (5 Dec 2026): `kind="enquiry"`.
 *
 * To the recycle bin: the document keeps its number, so no new one takes it,
 * and it can be restored exactly as it was. Permanently: gone at once with its
 * lines and files, and its number freed — when it is the latest, the next one
 * takes that number. A cancelled order the supplier has had (`sent`, deleted
 * by an admin, 30 Nov 2026), or an enquiry suppliers have had, keeps its
 * number out of use either way. A cancelled manufacturing order (16 Dec
 * 2026) asks the same: `kind="mo"`.
 */
export function DeleteOrderDialog({
  number,
  kind = 'order',
  sent = false,
  onChoose,
  onCancel,
}: {
  /** The document's number: PO-2627-0004, ENQ-2627-0001. */
  number: string
  /** A sample request (11 Dec 2026) asks the same question, of its rounds and files; a cancelled MO (16 Dec 2026), of its requisitions and job cards. */
  kind?: 'order' | 'enquiry' | 'sample' | 'mo'
  /** It went to the supplier (an order, before it was cancelled) or suppliers (an enquiry): its number is never given back. */
  sent?: boolean
  onChoose: (choice: DeleteChoice) => void
  onCancel: () => void
}) {
  // Escape backs out of this window only.
  useEscape(onCancel)
  const option =
    'border-border flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2'
  const enquiry = kind === 'enquiry'
  const sample = kind === 'sample'
  const mo = kind === 'mo'
  const noun = enquiry ? 'enquiry' : sample ? 'sample request' : mo ? 'manufacturing order' : 'order'
  const nextTaker = enquiry ? 'enquiry' : sample ? 'sample request' : mo ? 'MO' : 'purchase or service order'
  const contents = enquiry
    ? 'lines, suppliers’ rates and files'
    : sample
      ? 'rounds, history and files'
      : mo
        ? 'lines, requisitions and work cards'
        : 'lines and files'

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        className="glass-card w-full max-w-md p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-order-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="delete-order-title" className="text-foreground text-base font-semibold">
          Delete {number}?
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          {sent && !enquiry
            ? `${number} went to the supplier before it was cancelled. It can go only if nothing was received or billed against it.`
            : `Choose what happens to the ${noun} and its number.`}
        </p>

        <div className="mt-4 space-y-2">
          <button
            type="button"
            autoFocus
            className={`${option} hover:border-primary/50 hover:bg-primary/5 focus-visible:ring-primary/40`}
            onClick={() => onChoose('bin')}
          >
            <Archive size={18} className="text-primary mt-0.5 shrink-0" />
            <span className="min-w-0">
              <span className="text-foreground block text-sm font-medium">Move to recycle bin</span>
              <span className="text-muted-foreground mt-0.5 block text-xs">
                {number} stays reserved — no new {noun} takes it. Restore it any time from Settings → Recycle
                bin.
              </span>
            </span>
          </button>
          <button
            type="button"
            className={`${option} hover:border-red-500/50 hover:bg-red-500/5 focus-visible:ring-red-500/40`}
            onClick={() => onChoose('permanent')}
          >
            <Trash2 size={18} className="mt-0.5 shrink-0 text-red-400" />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-red-400">Delete permanently</span>
              <span className="text-muted-foreground mt-0.5 block text-xs">
                Gone for good with its {contents}; this cannot be undone.{' '}
                {sent
                  ? `Its number is not used again: ${enquiry ? 'suppliers have' : 'the supplier has'} had ${number}.`
                  : mo
                    ? `Its number is freed: if it is the newest MO, the next MO takes its number.`
                    : `Its number is freed: if it is the latest ${noun}, the next ${nextTaker} takes ${number}.`}
              </span>
            </span>
          </button>
        </div>

        <div className="mt-5 flex justify-end">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Keep it
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
