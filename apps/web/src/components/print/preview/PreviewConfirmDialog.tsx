'use client'

import { Component, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ArrowLeft, Check, FileSearch, Loader2, RotateCw, X } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { SheetModeProvider } from '@/components/print/sheetMode'
import { usePrintHeader, type PrintHeader, type PreviewDocType } from './printHeader'
import type { PreviewConfirm } from './usePreviewConfirm'

/**
 * The document a form is about to save, shown before it is (5 Dec 2026, the
 * purchase forms; every module's from 15 Dec). One window for every form, so
 * each reads the same way:
 *
 *   - the title bar says what it is and that nothing is saved yet;
 *   - the body is the printed sheet itself — the document's own component,
 *     drawn by DocumentSheet in its preview mode, on the grey desk the print
 *     page lays it on — scaled down to fit a narrow screen, never cropped;
 *     a form with no printed sheet behind it (`plain`, a Manufacturing Order)
 *     draws its own card at its own width instead, with nothing scaled;
 *   - the footer has two buttons: Back to Edit, and Confirm & Save.
 *
 * It sits over the form, which stays open and untouched behind it, so Back
 * to Edit (or Escape, or the ×) returns to every field as typed. Ctrl+S here
 * presses Confirm & Save, as it presses the main button of any window.
 *
 * Confirm & Save stays off until the sheet is drawn. If the letterhead cannot
 * be loaded, or the sheet fails to draw, the window says so and offers Back to
 * Edit only: the rule is that no document is saved unseen.
 */
export function PreviewConfirmDialog<T>({
  preview,
  docName,
  docType,
  number,
  actionNote,
  confirmLabel,
  plain,
  onConfirm,
  children,
}: {
  /** From usePreviewConfirm(): open/closed, the value it was opened with, the save lock. */
  preview: PreviewConfirm<T>
  /** What the document is called on screen: "Purchase Order", "Tax Invoice". */
  docName: string
  /** Which letterhead and template it prints with: 'PO', 'GRN', 'INV'… */
  docType: PreviewDocType
  /** The saved number, when an existing document is being changed. */
  number?: string | null
  /** What the button will do, if more than save: "Saves the order and marks it sent." */
  actionNote?: ReactNode
  /** The button's own words, when "Confirm & Save" would name a status the document doesn't get — e.g. a draft save, next to a real "Confirmed" state. */
  confirmLabel?: ReactNode
  /** No printed sheet behind this one (a Manufacturing Order): drawn at its own natural width, never forced onto an A4 canvas and scaled down. */
  plain?: boolean
  /** The form's own save, run once. It gets what `open` was called with. */
  onConfirm: (value: T) => unknown | Promise<unknown>
  /** The document, drawn from the form as it stands: the print page's own component. */
  children: (header: PrintHeader, value: T) => ReactNode
}) {
  if (!preview.isOpen) return null
  return (
    <PreviewWindow
      preview={preview}
      docName={docName}
      docType={docType}
      number={number}
      actionNote={actionNote}
      confirmLabel={confirmLabel}
      plain={plain}
      onConfirm={onConfirm}
    >
      {children}
    </PreviewWindow>
  )
}

function PreviewWindow<T>({
  preview,
  docName,
  docType,
  number,
  actionNote,
  confirmLabel = 'Confirm & Save',
  plain,
  onConfirm,
  children,
}: Parameters<typeof PreviewConfirmDialog<T>>[0]) {
  const { header, error: headerError, retry } = usePrintHeader(docType)
  const [drawError, setDrawError] = useState<string | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const busy = preview.busy

  // Escape is Back to Edit; it does nothing while the save runs.
  useEscape(() => preview.back())
  useDialogFocus(cardRef)
  // The page behind stays put while the preview is up.
  useEffect(() => {
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = before
    }
  }, [])

  const ready = Boolean(header) && !drawError
  const note =
    actionNote ??
    (number ? (
      <>
        Saving updates <span className="text-foreground font-medium">{number}</span>.
      </>
    ) : (
      'The document number is given when you save.'
    ))

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-stretch justify-center bg-black/70 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      {/* Solid, not the see-through glass card: over the dark veil a glass
          card's white turns a dull grey (5 Dec 2026). */}
      <div
        ref={cardRef}
        className="bg-card border-border flex h-full w-full max-w-[920px] flex-col self-center overflow-hidden rounded-xl border shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
      >
        {/* ── What this is ── */}
        <div className="border-border flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <FileSearch size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-foreground truncate text-lg font-semibold tracking-tight sm:text-xl">
                Preview · {docName}
              </h2>
              <p className="text-muted-foreground mt-0.5 line-clamp-2 text-[13px]">
                Check every detail. Nothing is saved until you press {confirmLabel}.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* badge-warning: amber-700 on the light theme. A `dark:` colour
                would win there too — the page always carries `dark`. */}
            <span className="badge-warning hidden whitespace-nowrap sm:inline-flex">Not saved yet</span>
            <button
              type="button"
              onClick={preview.back}
              className="btn-ghost p-2"
              aria-label="Back to edit"
              title="Back to edit (Esc)"
              disabled={busy}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* ── The sheet, on the print page's grey desk ── */}
        <div className="preview-desk relative min-h-0 flex-1 overflow-auto px-2 py-3 sm:px-5 sm:py-5">
          {headerError ? (
            <Problem
              text={`The preview could not be prepared: ${headerError}`}
              action={
                <button type="button" className="btn-secondary h-8 gap-1.5 px-3 text-xs" onClick={retry}>
                  <RotateCw size={13} /> Try again
                </button>
              }
            />
          ) : !header ? (
            <p className="text-foreground/80 flex items-center justify-center gap-2 py-16 text-sm">
              <Loader2 size={16} className="animate-spin" /> Preparing the document…
            </p>
          ) : (
            <DrawGuard onError={setDrawError}>
              <SheetModeProvider value="preview">
                {plain ? (
                  // No printed sheet behind this one: its own width, not an A4 canvas scaled to fit.
                  <div className="mx-auto w-full max-w-3xl">
                    <Draw render={() => children(header, preview.value as T)} />
                  </div>
                ) : (
                  <SheetFit>
                    {/* Built inside the guard: a slip in turning the form into the
                        document is caught here too, not only one in drawing it. */}
                    <Draw render={() => children(header, preview.value as T)} />
                  </SheetFit>
                )}
              </SheetModeProvider>
            </DrawGuard>
          )}
        </div>

        {/* ── Back, or save ── */}
        <div className="border-border flex shrink-0 flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
          <p className="text-muted-foreground min-w-0 flex-1 text-xs">
            {note}
            <span className="hidden lg:inline"> · Ctrl+S confirms, Esc goes back.</span>
          </p>
          {/* The two buttons stay side by side however long the note. */}
          <div className="flex shrink-0 gap-2">
          <button
            type="button"
            className="btn-secondary flex-1 gap-1.5 sm:flex-none"
            onClick={preview.back}
            disabled={busy}
          >
            <ArrowLeft size={15} /> Back to Edit
          </button>
          {/* What Ctrl+S presses while the preview is up. */}
          <span data-hotkey="save" className="contents">
            <button
              type="button"
              className="btn-primary flex-1 gap-1.5 sm:flex-none"
              onClick={() => void preview.confirm(onConfirm)}
              disabled={busy || !ready}
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
              {busy ? 'Saving…' : confirmLabel}
            </button>
          </span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function Problem({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-xl items-start gap-3 rounded-lg border border-red-500/40 bg-white p-4 text-sm text-red-700 shadow">
      <AlertCircle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2">
        <p>{text}</p>
        <p className="text-neutral-600">Go back to the form; nothing has been saved.</p>
        {action}
      </div>
    </div>
  )
}

/**
 * The A4 sheet at its real size when the window is wide enough, scaled down
 * to the window's width when it is not — a phone sees the whole page, as on
 * paper, rather than a strip of it. Scaling, not reflowing: the layout is the
 * printed one either way.
 */
function SheetFit({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<{ scale: number; height: number | undefined }>({ scale: 1, height: undefined })

  useLayoutEffect(() => {
    const o = outer.current
    const i = inner.current
    if (!o || !i) return
    const measure = () => {
      const natural = i.offsetWidth
      if (!natural) return
      const scale = Math.min(1, o.clientWidth / natural)
      const height = scale < 1 ? Math.ceil(i.offsetHeight * scale) : undefined
      setFit((f) => (f.scale === scale && f.height === height ? f : { scale, height }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(o)
    ro.observe(i)
    return () => ro.disconnect()
  }, [])

  return (
    <div ref={outer} style={{ display: 'flex', justifyContent: 'center', overflow: 'hidden', height: fit.height }}>
      <div
        ref={inner}
        style={{
          width: '210mm',
          flexShrink: 0,
          // Its own height, never the box's: stretched to the scaled height it
          // would be measured shorter each time and fold away to a line.
          alignSelf: 'flex-start',
          display: 'flow-root',
          transform: fit.scale < 1 ? `scale(${fit.scale})` : undefined,
          transformOrigin: 'top center',
        }}
      >
        {children}
      </div>
    </div>
  )
}

function Draw({ render }: { render: () => ReactNode }) {
  return <>{render()}</>
}

/**
 * A sheet that throws while drawing says so in the window, rather than taking
 * the form — and everything typed into it — down with it.
 */
class DrawGuard extends Component<{ children: ReactNode; onError: (message: string) => void }, { message: string | null }> {
  state = { message: null as string | null }

  static getDerivedStateFromError(err: unknown) {
    return { message: err instanceof Error ? err.message : String(err) }
  }

  componentDidCatch(err: unknown) {
    this.props.onError(err instanceof Error ? err.message : String(err))
  }

  render() {
    if (this.state.message) {
      return <Problem text={`The preview could not be drawn: ${this.state.message}`} />
    }
    return this.props.children
  }
}
