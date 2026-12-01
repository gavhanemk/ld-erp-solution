'use client'

import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ClipboardCheck, Clock, Loader2, Send } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'

/**
 * Asked when a customer's receipt is handed over for QC: check it now, or
 * later? (The owner's request of 1 Dec 2026, as the purchase receipt asks
 * after saving.)
 *
 * Both hand it over the same way — it waits for QC, on hold, not in stock.
 * "QC now" then opens the QC check for it straight away; "QC later" leaves it
 * in the list as "QC pending" for whoever does QC. Cancel hands nothing over
 * and goes back to the receipt.
 *
 * QC now is offered only to someone who may do this receipt's QC: QC rights,
 * and not the person who received it unless they are an approver — the same
 * rule as the list's "Record QC". Anyone else sees it greyed out, with why.
 */
export function HandOverQcPrompt({
  grnNumber,
  canQcNow,
  whyNot,
  busy,
  onNow,
  onLater,
  onCancel,
}: {
  /** The receipt's number, once it has one; a new receipt has none yet. */
  grnNumber?: string | null
  canQcNow: boolean
  /** Shown under a greyed-out "QC now". */
  whyNot?: string
  /** Which choice is being handed over, while it is. */
  busy: null | 'now' | 'later'
  onNow: () => void
  onLater: () => void
  onCancel: () => void
}) {
  useEscape(() => {
    if (!busy) onCancel()
  })
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref)

  const choice = (
    key: 'now' | 'later',
    icon: ReactNode,
    title: string,
    text: string,
    onClick: () => void,
    disabled: boolean,
    note?: string,
  ) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || !!busy}
      autoFocus={key === 'now' ? !disabled : !canQcNow}
      aria-describedby={note ? `hand-over-${key}-note` : undefined}
      className="border-border hover:border-primary/50 hover:bg-primary/5 flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-transparent"
    >
      <span className="bg-primary/10 border-primary/20 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border">
        {busy === key ? <Loader2 size={17} className="text-primary animate-spin" /> : icon}
      </span>
      <span className="min-w-0 pt-0.5">
        <span className="text-foreground block text-sm font-semibold">{title}</span>
        <span className="text-muted-foreground block text-[13px]">{text}</span>
        {note && (
          <span id={`hand-over-${key}-note`} className="warn-text mt-1 block text-xs">
            {note}
          </span>
        )}
      </span>
    </button>
  )

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        ref={ref}
        className="glass-card w-full max-w-md p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hand-over-title"
        aria-describedby="hand-over-text"
      >
        <div className="flex items-start gap-3">
          <div className="bg-primary/10 border-primary/20 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border">
            <Send size={17} className="text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="hand-over-title" className="text-foreground text-base font-semibold">
              Hand over for QC
            </h2>
            <p id="hand-over-text" className="text-muted-foreground mt-1 text-sm">
              {grnNumber ? `${grnNumber} stays` : 'The material stays'} on hold, not in stock, until QC has checked it and it is approved.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {choice('now', <ClipboardCheck size={17} className="text-primary" />, 'QC now', 'Check the material now', onNow, !canQcNow, canQcNow ? undefined : whyNot)}
          {choice('later', <Clock size={17} className="text-primary" />, 'QC later', 'Check the material later', onLater, false)}
        </div>

        <div className="mt-4 flex justify-end">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={!!busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
