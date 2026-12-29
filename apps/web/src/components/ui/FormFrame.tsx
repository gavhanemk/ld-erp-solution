'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, X, type LucideIcon } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'

/**
 * The frame every data-entry form sits in, the one the purchase order drew.
 *
 * Portalled to <body>. A dialog drawn inside the page sits in whatever box the
 * page transition made, so `fixed` measured from that box and a strip of page
 * showed above the dimmed cover. The cover stops where the sidebar ends, so
 * the menu stays usable with a form open; on a phone the sidebar is a drawer
 * and the cover takes the full width.
 *
 * A title bar with the form's icon and its main button, a body that is the
 * only thing to scroll, and a footer that stays in reach however long the
 * form. The card is as tall as what it holds, up to the screen.
 *
 * From the keyboard: the first box has focus when it opens, Tab goes round
 * inside it and not out to the page behind, Ctrl+S (⌘S) presses the main
 * button in the footer, and focus goes back where it was when it closes.
 */
export function FormFrame({
  icon: Icon,
  title,
  subtitle,
  primary,
  footer,
  footerNote,
  error,
  onClose,
  busy = false,
  width = 'max-w-5xl',
  primaryInHeader = true,
  primaryInFooter = true,
  headerExtra,
  layer = 'z-50',
  sheet = false,
  className = '',
  children,
}: {
  icon: LucideIcon
  title: string
  subtitle?: React.ReactNode
  /** The form's main button, repeated in the title bar on a wide screen. */
  primary: React.ReactNode
  /** Buttons for the footer, before the main one: usually Cancel. */
  footer?: React.ReactNode
  /** A short line at the left of the footer: what saving will do. */
  footerNote?: React.ReactNode
  error?: string | null
  onClose: () => void
  /** While saving, Escape and the close button do nothing. */
  busy?: boolean
  width?: string
  /** False keeps the main button in the footer only, for a window busy enough without it twice. */
  primaryInHeader?: boolean
  /**
   * False keeps it in the title bar only, on every screen: for a window whose
   * main button is not a save (a sheet's Print), so it is not there twice.
   */
  primaryInFooter?: boolean
  /** Beside the title, before the main button: a window's own steps (the Issue window, 28 Dec 2026). */
  headerExtra?: React.ReactNode
  /**
   * How high it sits. A window opened over a window that is not a FormFrame
   * (the packing window over Stickers ready, itself z-50) says z-[60], so it
   * is not drawn underneath it.
   */
  layer?: string
  /**
   * The purchase windows' look (22 Dec 2026, the owner: "as good as our other models"): white boxes, a light
   * window, round panel icons, dark table heads, full-size buttons at the foot — `.purchase-sheet` and its hooks.
   */
  sheet?: boolean
  /** A class of the window's own, for a finish only it has (the BOM window's, 23 Dec 2026). */
  className?: string
  children: React.ReactNode
}) {
  // Escape closes this form only — not the windows behind it.
  useEscape(() => {
    if (!busy) onClose()
  })
  const cardRef = useRef<HTMLDivElement>(null)
  useDialogFocus(cardRef)
  // Its own id: a form opened from another form has a title of its own.
  const titleId = useId()
  // The page behind must not scroll while the form is up.
  useEffect(() => {
    return lockBodyScroll()
  }, [])

  return createPortal(
    <div className={`fixed inset-0 ${layer} flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3`}>
      <div
        ref={cardRef}
        className={`glass-card po-form ${sheet ? 'purchase-sheet' : ''} ${className} flex max-h-full w-full ${width} flex-col self-center overflow-hidden`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <Icon size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                {title}
              </h2>
              {subtitle && (
                <p className="text-muted-foreground mt-0.5 line-clamp-2 text-[13px]">{subtitle}</p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra}
            {primaryInHeader && <div className={primaryInFooter ? 'hidden md:block' : ''}>{primary}</div>}
            <button
              type="button"
              onClick={onClose}
              className="btn-ghost p-2"
              aria-label="Close"
              disabled={busy}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className={`sheet-body flex-1 overflow-y-auto ${sheet ? 'space-y-4 px-5 py-4' : 'space-y-3 px-4 py-3'}`}>
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}
          {children}
        </div>

        <div className={`sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 ${sheet ? 'py-3.5' : 'py-3'}`}>
          {footerNote && (
            <p className="text-muted-foreground mr-auto min-w-0 text-xs">{footerNote}</p>
          )}
          {footer}
          {/* What Ctrl+S presses: this button, not a copy of it. */}
          {primaryInFooter && (
            <span data-hotkey="save" className="contents">
              {primary}
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
