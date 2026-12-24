'use client'

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Copy, X } from 'lucide-react'
import { api } from '@/lib/api'
import { formatRupees } from '@/lib/utils'
import { compareBomLines, type BomComparableLine } from '@ld-erp/shared'
import { BomCopyDialog, type BomCopyPlan } from './BomCopyDialog'
import type { Bom } from './BomFormDialog'

type Comparison = ReturnType<typeof compareBomLines>
interface Match {
  bom: Bom
  comparison: Comparison
  kind: string
  /** The same style, for any of the colours ticked: a BOM this one would stand beside. */
  sameTarget?: boolean
}
export interface BomReuseHandle {
  checkBeforeSave: (proceed: () => void) => Promise<void>
}
interface Props {
  styleId: string
  color: string
  /** Every colour ticked on the new BOM (21 Dec 2026): a style BOM for any of them is the same target. */
  colours?: string[]
  lines: BomComparableLine[]
  /** Kept for callers that still pass it; copying goes through the window and its plan (22 Dec 2026). */
  onCopy?: (bom: Bom) => void
  source?: Bom | null
  /** What copying a BOM would do to this one, and the copy: the form's own (smart copy, 22 Dec 2026). */
  planCopy: (bom: Bom) => Promise<BomCopyPlan>
  /** The BOM being made: its style, garment type and colours, for the window. */
  target: { styleCode: string | null; garment: string | null; colours: string[] }
  /** Open the style's own BOM in this window instead, to change it there (23 Dec 2026). Unset, the panel says where to find it. */
  onUseExisting?: (bom: Bom) => void
  itemLabels?: Record<string, { name: string; shade?: string; unit?: string; category?: string }>
  processLabels?: Record<string, string>
  disabled?: boolean
  /**
   * A separate BOM for some colours of a BOM (23 Dec 2026): the window opens on that BOM at once, to copy it for them,
   * and its "a BOM like this exists" notice is not raised — that BOM is the one being split from, on purpose.
   */
  openOn?: string | null
}
/** Every colour a BOM is for, its first first: one style BOM covers several (8 Dec 2026). */
const coloursOf = (b: Bom) => [...new Set([b.color ?? '', ...(b.colors ?? [])].filter((c) => c.trim()))]
const nameOf = (b: Bom) => `${b.style?.code ?? 'BOM'} · ${coloursOf(b).join(', ') || 'No colour'} · v${b.version}`

/*
 * Starting a new BOM from an existing one (22 Dec 2026, the owner: "the current UI is confusing"). One line on the
 * form — what it does, and the button — opening the window that shows a BOM in full and what copying it would do
 * to this style. Saving still asks first when a BOM like this one exists already, and those matches open the same
 * window, so nothing is ever copied without being seen.
 */
export const BomReusePanel = forwardRef<BomReuseHandle, Props>(function BomReusePanel(
  { styleId, color, colours = [], lines, source, disabled, planCopy, target, onUseExisting, openOn },
  ref
) {
  const panelRef = useRef<HTMLElement>(null)
  /** The window, and the BOM it opens on (a match, or the one a separate BOM is made from), or none (the list). */
  const [browse, setBrowse] = useState<{ open: boolean; id: string | null }>({ open: false, id: null })
  const [matches, setMatches] = useState<Match[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dismissed, setDismissed] = useState(Boolean(openOn))
  // Opened once, when the new BOM has its style and colours: the copy is matched to them.
  const openedOn = useRef(false)
  useEffect(() => {
    if (!openOn || openedOn.current || !styleId || !colours.length) return
    openedOn.current = true
    setBrowse({ open: true, id: openOn })
  }, [openOn, styleId, colours.length])
  const pendingSave = useRef<(() => void) | null>(null)
  const reviewed = useRef('')
  const checking = useRef(false)
  const fingerprint = JSON.stringify({ styleId, color, colors: colours, lines, excludeId: source?.id })
  const currentFingerprint = useRef(fingerprint)
  currentFingerprint.current = fingerprint
  const lastSuggestions = useRef('')
  const fetchMatches = async () => {
    const response = await api.post<{ data: Match[] }>('/masters/bom/similar', JSON.parse(fingerprint))
    return response.data
  }
  useEffect(() => {
    pendingSave.current = null
    let live = true
    const timer = setTimeout(() => {
      if (!styleId && !lines.length) {
        setMatches([])
        return
      }
      void fetchMatches()
        .then((data) => {
          if (!live) return
          setMatches(data)
          const key = data.map((m) => `${m.bom.id}:${m.kind}`).join('|')
          if (key !== lastSuggestions.current) {
            setDismissed(false)
            lastSuggestions.current = key
          }
        })
        .catch(() => {
          /* Save checks expose failures with a retry/continue choice. */
        })
    }, 650)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [fingerprint]) // eslint-disable-line react-hooks/exhaustive-deps
  useImperativeHandle(ref, () => ({
    checkBeforeSave: async (proceed) => {
      if (checking.current) return
      if (reviewed.current === fingerprint) {
        proceed()
        return
      }
      checking.current = true
      setBusy(true)
      try {
        const data = await fetchMatches()
        if (currentFingerprint.current !== fingerprint) return
        if (!data.length) {
          reviewed.current = fingerprint
          proceed()
          return
        }
        setMatches(data)
        setDismissed(false)
        pendingSave.current = proceed
        panelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      } catch {
        setError('Similarity check is unavailable. You can continue creating your BOM.')
        pendingSave.current = proceed
        panelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
        setDismissed(false)
      } finally {
        checking.current = false
        setBusy(false)
      }
    },
  }))
  // The style's own BOM for these colours, in use: offered first, to use instead of making another.
  const own = matches.find((m) => m.sameTarget && m.bom.status !== 'OBSOLETE')
  const continueNew = () => {
    reviewed.current = fingerprint
    setDismissed(true)
    setError('')
    const proceed = pendingSave.current
    pendingSave.current = null
    proceed?.()
  }
  // The copy, then the window closed and the suggestions put away: what was copied is now this BOM's.
  const plan = async (bom: Bom): Promise<BomCopyPlan> => {
    const p = await planCopy(bom)
    return {
      ...p,
      apply: () => {
        p.apply()
        pendingSave.current = null
        reviewed.current = ''
        setBrowse({ open: false, id: null })
        setDismissed(true)
      },
    }
  }
  return (
    <section ref={panelRef} className="border-border bg-card space-y-3 rounded-xl border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Start from an existing BOM</p>
          <p className="text-muted-foreground text-[13px]">
            {source
              ? `Copied from ${nameOf(source)}, matched to this style's colours. Your changes are this BOM's own.`
              : "See a BOM in full, then copy its materials and costing, matched to this style's colours."}
          </p>
        </div>
        <button type="button" className="btn-secondary" disabled={disabled} onClick={() => setBrowse({ open: true, id: null })}>
          <Copy size={15} />
          {source ? 'Choose another BOM' : 'Choose a BOM'}
        </button>
      </div>
      {!dismissed && (matches.length > 0 || error) && (
        <div role="status" className="border-primary/20 bg-primary/5 space-y-2 rounded-lg border p-3">
          <div className="flex justify-between gap-2">
            <p className="text-sm font-semibold">{matches.length ? 'A BOM like this one exists already' : 'Similarity check'}</p>
            <button type="button" aria-label="Dismiss BOM suggestions" onClick={continueNew}>
              <X size={15} />
            </button>
          </div>
          {error && <p className="text-destructive text-xs">{error}</p>}
          {own && (
            /*
             * The style already has a BOM for these colours (23 Dec 2026, the owner: "give 2 options, use that BOM or
             * create new anyway"): open that one here to change it, or go on making another, saved as its next version.
             */
            <div className="text-foreground space-y-2 rounded-md bg-amber-500/10 px-2.5 py-2 text-[13px]" data-testid="bom-already-for-colours">
              <p>
                <b>
                  {own.bom.style?.code} already has a BOM for {coloursOf(own.bom).join(', ')}
                </b>{' '}
                (v{own.bom.version}, {own.bom.status === 'APPROVED' ? 'approved' : 'a draft'}).
                {onUseExisting ? ' Use it, or make a new one anyway.' : ' To change it, close this and Edit it in the BOM list.'}
              </p>
              {onUseExisting && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-primary h-8 px-3 text-xs" disabled={disabled || busy} onClick={() => onUseExisting(own.bom)}>
                    Use that BOM
                  </button>
                  <button type="button" className="btn-secondary h-8 px-3 text-xs" disabled={disabled || busy} onClick={continueNew}>
                    Create new anyway
                  </button>
                  <span className="text-muted-foreground text-xs">
                    {own.bom.status === 'APPROVED'
                      ? 'Use that BOM opens it here; a change to it is saved as a new version. A new one is saved as a draft.'
                      : 'Use that BOM opens it here to change it. A new one is saved as its next version, a draft.'}
                  </span>
                </div>
              )}
            </div>
          )}
          {matches.slice(0, 3).map((m) => (
            <div key={m.bom.id} className="border-border/50 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <div className="text-[13px]">
                <p className="font-medium">
                  {nameOf(m.bom)} <span className="text-muted-foreground">· {m.bom.status === 'APPROVED' ? 'approved' : m.bom.status === 'DRAFT' ? 'draft' : 'obsolete'}</span>
                </p>
                <p className="text-muted-foreground">
                  {m.comparison.matched} of {Math.max(lines.length, m.bom.lines?.length ?? 0)} materials the same ·{' '}
                  {m.kind === 'EXACT'
                    ? 'exactly the same'
                    : m.kind === 'IDENTICAL_COMPONENTS'
                      ? 'the same materials'
                      : m.kind === 'SAME_TARGET'
                        ? 'same style and colours'
                        : `${m.comparison.rows.filter((r) => r.kind !== 'unchanged').length} differences`}{' '}
                  · {formatRupees(Number(m.bom.costPerPiece ?? m.bom.totalCost ?? 0))}
                </p>
              </div>
              <button type="button" className="btn-secondary h-8 text-xs" disabled={disabled} onClick={() => setBrowse({ open: true, id: m.bom.id })}>
                See it and copy
              </button>
            </div>
          ))}
          {!(own && onUseExisting) && (
            <button type="button" className="btn-ghost text-xs" disabled={busy || disabled} onClick={continueNew}>
              Carry on with my own BOM
            </button>
          )}
        </div>
      )}
      {browse.open && <BomCopyDialog target={target} initialId={browse.id} excludeId={null} plan={plan} onClose={() => setBrowse({ open: false, id: null })} />}
    </section>
  )
})
