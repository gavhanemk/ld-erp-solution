'use client'

import { FileText, Pencil } from 'lucide-react'
import { cn, formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { isCheck, pcs, type FlowStep, type JobCardDetail } from './types'
import { workCardGroups, type WorkCardFact } from './workCardFacts'

/**
 * The top of a department's sheet: the order, the style and its fabric, and
 * what this stage works to. Read from the job card.
 *
 * Only what tells something (22 Dec 2026, the owner: the same order number
 * showed as Ref no., Order no., Project ID and Order). An order made for stock
 * fills its order no., project ID and ref no. with its own number, so a field
 * that only repeats a number already shown is left out, and an empty optional
 * one (print / design, lot no.) is not shown as a dash; anything typed that
 * differs still shows. Figures the tiles above already give (order qty, cut,
 * the stage's name) are not repeated here. Folds away.
 */
export function SheetHeader({
  d,
  step,
  fabricCodes,
  fabricUnit,
  fabricColours,
  onSetDue,
  onEdit,
}: {
  d: JobCardDetail
  step?: FlowStep
  /** The fabric's item code(s), as the store knows it (FAB-023/WT), where the sheet has read them. */
  fabricCodes?: string
  /** Its unit (mtr, kg), the same word the next action uses; m when not read. */
  fabricUnit?: string
  /** The fabric item's own colour(s), as the store knows them; else read from the fabric's description. */
  fabricColours?: string
  /** Opens the order's details, where its due date is set: "No due date" then offers it. */
  onSetDue?: () => void
  /** Opens the order's details, where these fields are put right (lot no., print / design, metres, ratio, note…). */
  onEdit?: () => void
}) {
  const c = d.card
  const none = (text: string) => <span className="text-muted-foreground font-normal">{text}</span>
  /** A fact's value as the panel shows it: quiet when empty, amber when a warning, its note after it. */
  const shownValue = (f: WorkCardFact): React.ReactNode => {
    if (f.label === 'Due' && f.empty) {
      return (
        <span className="text-muted-foreground">
          {f.value}
          {onSetDue && (
            <>
              {' · '}
              <button type="button" className="text-primary font-semibold hover:underline" onClick={onSetDue}>
                Set it
              </button>
            </>
          )}
        </span>
      )
    }
    if (f.empty) return none(f.value)
    const value = f.warn ? (
      <span className="warn-text font-semibold" title="Set the BOM's fabric by colour if this is not meant">
        {f.value}
      </span>
    ) : f.wrap ? (
      <span className="block whitespace-normal">{f.value}</span>
    ) : (
      f.value
    )
    if (!f.note) return value
    return (
      <>
        {value} <span className={f.late ? 'text-red-500' : 'text-muted-foreground font-normal'}>{f.note}</span>
      </>
    )
  }
  const groups = workCardGroups(d, { step, fabricCodes, fabricUnit, fabricColours })
  return (
    <Section
      icon={FileText}
      title="Work card details"
      actions={
        onEdit ? (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={onEdit} title="Lot no., print / design, metres, ratio, due date, note…">
            <Pencil size={13} /> Edit details
          </button>
        ) : undefined
      }
      foldable
      // Folded on a phone, so the figures, the next action and the tabs come first; open on a desk.
      openByDefault={typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches}
      summary={[c.jobCardNumber, d.line ? `${d.line.style.code} ${d.line.color}` : null, c.fabricQuality].filter(Boolean).join(' · ')}
    >
      {/* Three columns with a line between them; each a label and its value, both readable (22 Dec 2026). */}
      <div className="grid gap-y-5 md:grid-cols-3 md:divide-x md:divide-border/70">
        {groups.map((g, i) => (
          <div key={g.title} className={cn('min-w-0', i > 0 && 'md:pl-6', i < groups.length - 1 && 'md:pr-6')}>
            <p className="text-muted-foreground mb-2.5 text-xs font-semibold uppercase tracking-wide">{g.title}</p>
            <dl className="space-y-2 text-sm">
              {g.facts.map((f) => (
                <div key={f.label} className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-baseline gap-3" title={`${f.label}: ${f.source}`}>
                  <dt className="text-muted-foreground">{f.label}</dt>
                  {/* Cut short to fit, in full on hover. */}
                  <dd className="text-foreground truncate font-medium" title={f.empty ? undefined : f.value}>
                    {shownValue(f)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Section>
  )
}

/**
 * The stage's figures in a row of tiles, read before anything else on the
 * sheet: the same totals as its size table, in its words. At cutting: ordered,
 * with the contractors, cut, sent on and cut waiting to send. At any other
 * stage: on the way, received, processed (passed, at a check), sent on (into
 * finished goods, at the last), in hand — or with the unit, outside — and
 * damaged.
 */
export function SheetFigures({ d, step }: { d: JobCardDetail; step: FlowStep }) {
  const f = step.figures
  const next = step.next ? d.steps.find((s) => s.id === step.next!.id) : null
  const outside = step.execution === 'OUTSOURCED'
  const check = isCheck(step)
  const tiles: Array<{ label: string; value: number; tone?: 'primary' | 'warn' }> =
    step.kind === 'CUTTING'
      ? [
          { label: 'Order qty', value: d.line?.totalQty ?? 0 },
          { label: 'With contractors', value: d.cuttings.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + c.plannedPieces, 0) },
          { label: 'Cut', value: f?.completed ?? 0, tone: 'primary' },
          { label: `Sent to ${next?.name ?? 'next'}`, value: f?.sentOn ?? 0 },
          { label: 'Cut, waiting to send', value: f?.waiting ?? 0, tone: 'warn' },
        ]
      : [
          { label: 'On the way here', value: f?.inTransit ?? 0 },
          { label: outside ? 'Sent to unit' : 'Received', value: f?.received ?? 0 },
          { label: check ? 'Good' : 'Processed', value: f?.completed ?? 0, tone: 'primary' },
          { label: step.last ? 'Into finished goods' : 'Sent on', value: step.last ? (f?.packed ?? 0) : (f?.sentOn ?? 0) },
          { label: outside ? 'With the unit' : 'In hand', value: outside ? (f?.atVendor ?? 0) : (f?.inHand ?? 0) + (f?.waiting ?? 0) },
          { label: check ? 'Rejected / damaged' : 'Damaged', value: (f?.damaged ?? 0) + (f?.rejected ?? 0), tone: 'warn' },
        ]
  return (
    <div className={cn('grid grid-cols-3 gap-2', tiles.length === 6 ? 'lg:grid-cols-6' : 'lg:grid-cols-5')} aria-label={`${step.name} figures`}>
      {tiles.map((t) => (
        <div key={t.label} className="border-border bg-card rounded-lg border px-2.5 py-1.5 sm:px-3 sm:py-2">
          <div className={cn('text-lg font-semibold tabular-nums sm:text-xl', t.value > 0 && t.tone === 'primary' ? 'text-primary' : t.value > 0 && t.tone === 'warn' ? 'warn-text' : 'text-foreground')}>
            {pcs(t.value)}
          </div>
          <div className="text-muted-foreground text-xs leading-tight sm:text-[13px]">{t.label}</div>
        </div>
      ))}
    </div>
  )
}

/** Size by size: a row of figures across the line's sizes, with a total. */
export function SizeTable({
  d,
  rows,
}: {
  d: JobCardDetail
  /** signed: a change, shown as +20 / −20 (a size change moves pieces between sizes, so its total is nought). */
  rows: Array<{ label: string; of: (sizeId: string) => number; total?: number; tone?: 'muted' | 'primary' | 'warn'; signed?: boolean }>
}) {
  const sizes = d.line?.sizes ?? []
  if (!sizes.length) return null
  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      {/* The names in a column of their own width, the sizes sharing the rest (22 Dec 2026: the name column took most of it). */}
      <table className="data-table w-full table-fixed" style={{ minWidth: `${14 + (sizes.length + 1) * 5.5}rem` }}>
        <colgroup>
          <col style={{ width: '14rem' }} />
        </colgroup>
        <thead>
          <tr className="bg-secondary">
            <th>Size</th>
            {sizes.map((z) => (
              <th key={z.id} style={{ textAlign: 'right' }}>
                {z.code}
              </th>
            ))}
            <th style={{ textAlign: 'right' }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const values = sizes.map((z) => r.of(z.id))
            const total = r.total ?? values.reduce((s, n) => s + n, 0)
            // Amber (or teal) only when the row has something in it: a row of noughts reads as plain.
            const some = values.some((v) => v !== 0)
            const cls = r.tone === 'muted' ? 'text-muted-foreground' : !some ? '' : r.tone === 'primary' ? 'text-primary' : r.tone === 'warn' ? 'warn-text' : ''
            // 0, never a dash (the owner, 22 Dec 2026, as on Production Progress).
            const shown = (v: number) => (r.signed ? (v > 0 ? `+${pcs(v)}` : v < 0 ? `−${pcs(-v)}` : '0') : pcs(v))
            return (
              <tr key={r.label}>
                <td className={`truncate text-sm font-medium ${cls}`}>{r.label}</td>
                {values.map((v, i) => (
                  <td key={sizes[i].id} className={`text-right text-sm tabular-nums ${cls}`}>
                    {shown(v)}
                  </td>
                ))}
                <td className={`text-right text-sm font-semibold tabular-nums ${cls}`}>{r.signed ? shown(total) : pcs(total)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
