'use client'

import { Package, RotateCcw } from 'lucide-react'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { pcs } from './types'
import { sizeBundles, splitText } from './bundleSplit'

/*
 * The bundles of a Receive cut, a step of its own after the pieces (24 Dec 2026, the owner: "keep piece receiving
 * and bundle creation as two separate steps"). Each size's good pieces are tied into bundles of the standard
 * quantity, the last one smaller (25 at 10 is 10 + 10 + 5), and a last bundle of a few pieces joins the one before
 * it (23 at 10 is 10 + 13); both come from Settings → Stickers and floor, and the pieces per bundle can be changed
 * for this receipt. A size tied differently is typed by hand, and is kept as typed when its good pieces change:
 * its row then says what is wrong. Each bundle gets its own number and QR sticker when saved.
 */

export type BundleSize = { id: string; code: string; good: number }

/** The bundles as they stand: size by size, how many, which sizes do not add up, and the list to save. */
export function bundlesFor(sizes: BundleSize[], per: number, typed: Record<string, string>, small = 0) {
  const rows = sizes.map((z) => ({ ...z, ...sizeBundles(z.good, per, typed[z.id], small) }))
  return {
    rows,
    count: rows.reduce((s, r) => s + r.qtys.length, 0),
    bad: rows.filter((r) => r.error).map((r) => r.code),
    list: rows.flatMap((r) => (r.error ? [] : r.qtys.map((qty) => ({ sizeId: r.id, qty })))),
    /** Sizes with good pieces and no bundles yet: no pieces per bundle entered, and not typed by hand. */
    missing: rows.filter((r) => r.good > 0 && !r.changed && !r.qtys.length).map((r) => r.code),
  }
}

export function BundlesSection({
  sizes,
  per,
  small,
  onPer,
  typed,
  onTyped,
}: {
  sizes: BundleSize[]
  /** Pieces per bundle for this receipt, as typed: empty until the user enters it (24 Dec 2026). */
  per: string
  /** A last bundle this small or smaller joins the one before it (Settings). */
  small: number
  onPer: (v: string) => void
  /** Sizes whose bundles were changed by hand: the text typed. */
  typed: Record<string, string>
  onTyped: (typed: Record<string, string>) => void
}) {
  const perQty = Number(per) || 0
  const b = bundlesFor(sizes, perQty, typed, small)
  const good = sizes.reduce((s, z) => s + z.good, 0)
  const dash = <span className="text-muted-foreground">—</span>
  /** A size changed by hand (its text), or back to the standard split (undefined). */
  const setTyped = (sizeId: string, text: string | undefined) => {
    const next = { ...typed }
    if (text === undefined) delete next[sizeId]
    else next[sizeId] = text
    onTyped(next)
  }

  return (
    <Section
      icon={Package}
      title="Bundles"
      actions={
        <label className="flex items-center gap-2 text-xs font-medium" id="bundles-per">
          Pieces per bundle
          <StepInput className={`form-input h-8 w-20 text-right text-sm tabular-nums ${b.missing.length ? 'border-amber-400' : ''}`} value={per} min={1} max={1000} onValueChange={onPer} aria-label="Pieces per bundle" />
        </label>
      }
    >
      <p className="text-muted-foreground mb-3 text-sm">
        Enter the bundles as they are actually tied. Each bundle gets its own number and sticker.
      </p>
      {b.missing.length > 0 && <p className="warn-text -mt-1 mb-3 text-sm font-medium">Enter pieces per bundle, or type each size’s bundles.</p>}
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="data-table table-totals w-full table-fixed text-sm" style={{ minWidth: '34rem' }}>
          <colgroup>
            <col style={{ width: '14%' }} />
            <col style={{ width: '18%' }} />
            <col />
            <col style={{ width: '9rem' }} />
          </colgroup>
          <thead>
            <tr className="bg-secondary whitespace-nowrap">
              <th>Size</th>
              <th style={{ textAlign: 'right' }}>Good pieces</th>
              <th title="The pieces in each bundle, e.g. 10 + 10 + 5">Pieces in each bundle</th>
              <th style={{ textAlign: 'right' }}>Bundles</th>
            </tr>
          </thead>
          <tbody data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
            {b.rows.map((r) => (
              <tr key={r.id} id={`bundles-${r.id}`} data-grid-row>
                <td className="font-semibold">{r.code}</td>
                <td className="text-right tabular-nums">{r.good ? pcs(r.good) : dash}</td>
                <td>
                  {r.good > 0 ? (
                    <>
                      <input
                        className={`form-input h-9 w-full text-sm tabular-nums ${r.error ? 'border-red-400' : ''}`}
                        value={r.changed ? typed[r.id] : splitText(r.qtys)}
                        placeholder={perQty ? undefined : 'e.g. 10 + 10 + 5'}
                        maxLength={400}
                        onChange={(e) => setTyped(r.id, e.target.value)}
                        // Left empty, or typed back to the standard: it follows the standard again.
                        onBlur={(e) => {
                          const t = e.target.value.trim()
                          const standardText = splitText(sizeBundles(r.good, perQty, undefined, small).qtys)
                          if (!t || (!r.error && splitText(r.qtys) === standardText)) setTyped(r.id, undefined)
                        }}
                        aria-label={`Size ${r.code} bundles`}
                      />
                      {(r.error || r.changed) && (
                        <span className={`mt-0.5 flex items-center gap-2 text-xs ${r.error ? 'text-red-400' : 'text-muted-foreground'}`}>
                          {r.error ?? 'Changed by hand'}
                          <button type="button" data-grid-skip className="text-primary inline-flex items-center gap-1 hover:underline" onClick={() => setTyped(r.id, undefined)}>
                            <RotateCcw size={11} /> {perQty ? `Use bundles of ${perQty}` : 'Clear'}
                          </button>
                        </span>
                      )}
                    </>
                  ) : (
                    dash
                  )}
                </td>
                <td className="text-right font-semibold tabular-nums">{r.error ? dash : r.qtys.length || dash}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="text-right tabular-nums">{pcs(good)}</td>
              <td />
              <td className="text-right tabular-nums">{b.count ? `${b.count} ${b.count === 1 ? 'bundle' : 'bundles'}` : ''}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Section>
  )
}
