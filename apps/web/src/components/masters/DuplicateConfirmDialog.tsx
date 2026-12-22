'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, ExternalLink, PencilLine, Plus } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'

/** One record that looks like what is being saved, with its details beside the form's. */
export interface DuplicateMatch {
  row: Record<string, unknown>
  name: string
  code: string | null
  /** Its details; `yours` is the form's value where the two differ. */
  lines: Array<{ label: string; existing: string; yours?: string }>
  /** More to say about it, read when the window opens (an item's colours and sizes). */
  extra?: () => Promise<string | null>
  /**
   * Exactly the same as what is being saved — a name the server keeps unique
   * (the owner, 1 Dec 2026: "keep names unique"). Not saved anyway: the
   * person tells the two apart, or opens this one.
   */
  identical?: boolean
  /** The colour the new one would be (its name, or its Colour box): offered as a colour of this one instead. */
  colour?: string
}

/**
 * Asked on Save when what is typed looks like a record already here (the
 * owner's rules, 1 Dec 2026). It informs, it does not block: the person sees
 * each look-alike with its details, the ones that differ from the form
 * marked, and decides — open the existing one (to add a colour or size there,
 * say), save this one anyway as a separate record, or go back to the form.
 */
export function DuplicateConfirmDialog({
  matches,
  isEdit,
  onOpenExisting,
  onSaveAnyway,
  onChangeName,
  onCancel,
  onAddColour,
  onUseExisting,
}: {
  matches: DuplicateMatch[]
  isEdit: boolean
  /** Opens the existing record in this form instead; absent where that cannot be done. */
  onOpenExisting?: (row: Record<string, unknown>) => void
  onSaveAnyway: () => void
  /** Back to the form with the cursor in the name, for an identical name. */
  onChangeName: () => void
  onCancel: () => void
  /** Adds the colour to the existing one (its Variants window), in place of a new record. */
  onAddColour?: (row: Record<string, unknown>, colour: string) => void
  /** Uses the existing one where the form was opened for it (a BOM line), in place of a new record. */
  onUseExisting?: (row: Record<string, unknown>) => void
}) {
  const sameName = matches.some((m) => m.identical)
  // Escape goes back to the form, not past it.
  useEscape(onCancel)
  const [extras, setExtras] = useState<Record<number, string | null>>({})
  const [going, setGoing] = useState(false)

  useEffect(() => {
    let alive = true
    matches.forEach((m, i) => {
      if (!m.extra) return
      void m
        .extra()
        .catch(() => null)
        .then((text) => alive && setExtras((e) => ({ ...e, [i]: text })))
    })
    return () => {
      alive = false
    }
  }, [matches])

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onCancel}>
      <div
        className="glass-card flex max-h-[90vh] w-full max-w-xl flex-col p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-confirm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <AlertTriangle size={20} className="warn-text mt-0.5 shrink-0" />
          <div className="min-w-0">
            <h2 id="duplicate-confirm-title" className="text-foreground text-base font-semibold">
              {matches.length === 1 ? 'This looks like one already here' : `This looks like ${matches.length} already here`}
            </h2>
            <p className="text-muted-foreground mt-1 text-sm">
              {sameName
                ? 'An item with exactly this name is already here. Another colour or size of it belongs on that item; a genuinely different item needs something in its name that tells the two apart, such as the count, the supplier or the design number.'
                : 'Another colour or size of the same thing belongs on the existing one. Save this only if it is genuinely separate.'}
            </p>
          </div>
        </div>

        <div className="mt-4 min-h-0 space-y-3 overflow-y-auto">
          {matches.map((m, i) => (
            <div key={String(m.row.id ?? i)} className="border-border rounded-lg border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="text-foreground text-sm font-semibold">
                  {m.name}
                  {m.identical && <span className="warn-text ml-2 text-xs font-medium">Same name</span>}
                </p>
                {m.code &&
                  (onOpenExisting ? (
                    <button
                      type="button"
                      className="text-primary inline-flex items-center gap-1 font-mono text-xs font-semibold hover:underline"
                      onClick={() => onOpenExisting(m.row)}
                      title="Open it to view or edit"
                    >
                      {m.code} <ExternalLink size={12} />
                    </button>
                  ) : (
                    <span className="text-muted-foreground font-mono text-xs">{m.code}</span>
                  ))}
              </div>
              <dl className="mt-2 grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                {m.lines.map((l) => (
                  <div key={l.label} className="contents">
                    <dt className="text-muted-foreground">{l.label}</dt>
                    <dd className="text-foreground min-w-0 break-words">
                      {l.existing || '—'}
                      {l.yours !== undefined && <span className="warn-text block">Yours: {l.yours || '—'}</span>}
                    </dd>
                  </div>
                ))}
                {m.extra && (
                  <div className="contents">
                    <dt className="text-muted-foreground">Colours &amp; sizes</dt>
                    <dd className="text-foreground min-w-0 break-words">{i in extras ? extras[i] || 'None' : 'Reading…'}</dd>
                  </div>
                )}
              </dl>
              {m.colour && onAddColour && (
                // Another colour of the same thing goes on it as a colour, not as another item (21 Dec 2026).
                <div className="border-primary/40 bg-primary/5 mt-3 rounded-md border p-2.5 text-xs">
                  <p className="text-foreground">
                    {m.colour} belongs on {m.code ?? m.name} as one of its colours: no new item needed.
                  </p>
                  <button type="button" className="btn-primary mt-2 h-8 px-3 text-xs" onClick={() => onAddColour(m.row, m.colour!)}>
                    <Plus size={13} /> Add {m.colour} to {m.code ?? m.name}
                  </button>
                </div>
              )}
              {onUseExisting && (
                <button type="button" className="btn-primary mt-3 mr-2 h-8 px-3 text-xs" onClick={() => onUseExisting(m.row)}>
                  Use {m.code ?? 'it'}
                </button>
              )}
              {onOpenExisting && (
                <button type="button" className="btn-secondary mt-3 h-8 px-3 text-xs" onClick={() => onOpenExisting(m.row)}>
                  View / edit {m.code ?? 'it'}
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel} autoFocus>
            Cancel
          </button>
          {sameName ? (
            <button type="button" className="btn-primary" onClick={onChangeName}>
              <PencilLine size={15} /> Change the name
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={going}
              onClick={() => {
                // Pressed once: a second press would not save a second record, but it says so plainly.
                setGoing(true)
                onSaveAnyway()
              }}
            >
              <Plus size={15} /> {isEdit ? 'Save anyway' : 'Add anyway'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
