'use client'

import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ClipboardCheck, Clock, Loader2, Lock, Send, X } from 'lucide-react'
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
 *
 * Since 3 Dec 2026 it is laid out as the app's windows are (header, body,
 * footer) and shows what is being handed over, so it is checked once more.
 */
export interface HandOverSummary {
  customer: string
  /** Their challan (D.C.) number, as typed. */
  challan: string
  store: string
  lines: number
  /** What was received, a figure per unit: "2,000 mtr", "50 pcs". */
  received: string[]
}

export function HandOverQcPrompt({
  grnNumber,
  summary,
  canQcNow,
  whyNot,
  busy,
  onNow,
  onLater,
  onCancel,
}: {
  /** The receipt's number, once it has one; a new receipt has none yet. */
  grnNumber?: string | null
  summary?: HandOverSummary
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
      className="border-border hover:border-primary hover:bg-primary/5 focus-visible:border-primary focus-visible:ring-primary/30 group flex h-full w-full flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-transparent"
    >
      <span className="bg-primary/10 border-primary/20 flex h-10 w-10 items-center justify-center rounded-xl border">
        {busy === key ? <Loader2 size={18} className="text-primary animate-spin" /> : icon}
      </span>
      <span className="text-foreground text-sm font-semibold">{title}</span>
      <span className="text-muted-foreground text-[13px] leading-snug">{text}</span>
      {note && (
        <span id={`hand-over-${key}-note`} className="warn-text text-xs">
          {note}
        </span>
      )}
    </button>
  )

  const fact = (label: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground mt-0.5 break-words text-sm font-medium">{value}</dd>
    </div>
  )

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        ref={ref}
        className="glass-card w-full max-w-xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hand-over-title"
        aria-describedby="hand-over-text"
      >
        <div className="border-border flex items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <Send size={18} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="hand-over-title" className="text-foreground truncate text-lg font-semibold tracking-tight">
                Hand over for QC{grnNumber ? ` · ${grnNumber}` : ''}
              </h2>
              <p className="text-muted-foreground mt-0.5 text-[13px]">Choose when the material is checked.</p>
            </div>
          </div>
          <button type="button" className="btn-ghost p-2" onClick={onCancel} disabled={!!busy} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {summary && (
            <dl className="border-border grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border p-4">
              {fact('Customer', summary.customer || '—')}
              {fact('Their challan', summary.challan || '—')}
              {fact('Into store', summary.store || '—')}
              {fact(
                summary.lines === 1 ? '1 line' : `${summary.lines} lines`,
                <span className="tabular-nums">{summary.received.length ? summary.received.join(' · ') : '—'}</span>,
              )}
            </dl>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            {choice(
              'now',
              <ClipboardCheck size={18} className="text-primary" />,
              'QC now',
              'Hand it over and open the QC check straight away.',
              onNow,
              !canQcNow,
              canQcNow ? undefined : whyNot,
            )}
            {choice(
              'later',
              <Clock size={18} className="text-primary" />,
              'QC later',
              'Hand it over; it waits in the list as “QC pending” for whoever does QC.',
              onLater,
              false,
            )}
          </div>
        </div>

        <div className="border-border flex flex-wrap items-center justify-end gap-3 border-t px-5 py-3">
          <p id="hand-over-text" className="text-muted-foreground mr-auto flex min-w-0 items-center gap-1.5 text-xs">
            <Lock size={13} className="shrink-0" />
            On hold, not in stock, until QC has checked it and it is approved.
          </p>
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={!!busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
