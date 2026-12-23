'use client'
import { Lock, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ChecklistItem, FillPlan, FillRow, ReadFlag, TechPackReading } from '../types'

/**
 * The review window's lists (LD-550): the flags, the rows the server planned,
 * what Fill wrote, and the Masters checklist. Every row is the server's answer
 * (POST …/plan), drawn as it is; nothing here works out what Fill would do.
 * All text is plain text, so whatever the model wrote is never run as markup.
 */

export const pageText = (pages: number[]) => pages.map((n) => `p.${n}`).join(', ')

const HEADING = 'text-muted-foreground text-xs font-semibold tracking-wide uppercase'

/** A value that may be long (a description): it scrolls inside its own line rather than stretching the list. */
const Value = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <span className={cn('inline-block max-h-24 max-w-full overflow-y-auto break-words whitespace-pre-wrap align-top', className)}>{children}</span>
)

export function ReadFlags({ flags }: { flags: ReadFlag[] }) {
  if (!flags.length) return null
  return (
    <ul className="space-y-1" aria-label="Warnings from the read">
      {flags.map((f, i) => (
        <li key={i} className="warn-text flex items-start gap-2 text-sm">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">
            {f.text}
            {f.pages.length > 0 && ` (${pageText(f.pages)})`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** One row the plan gives: a tick, a lock with its reason, or "already there". */
function PlanRow({ row, checked, disabled, onToggle }: { row: FillRow; checked: boolean; disabled: boolean; onToggle: () => void }) {
  const different = row.now !== null && !row.same
  // The brief is added to, never replaced: say so rather than show the whole brief as "Now".
  const added = row.key === 'request.brief' && row.now !== null && !row.same
  return (
    <li className={cn('flex items-start gap-2.5 py-1.5 text-sm', row.same && 'text-muted-foreground')}>
      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
        {row.same ? null : row.blocked ? (
          <Lock size={13} className="text-muted-foreground" aria-label="Cannot be filled" />
        ) : (
          <input
            type="checkbox"
            className="accent-primary h-4 w-4"
            checked={checked}
            disabled={disabled}
            onChange={onToggle}
            aria-label={`Fill ${row.label}`}
          />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="min-w-0">
          <span className="font-medium">{row.label}</span>
          <span className="text-muted-foreground"> · </span>
          {added ? (
            <>
              <span className="text-muted-foreground">Added to the end: </span>
              <Value>{row.read}</Value>
            </>
          ) : different ? (
            <>
              <span className="text-muted-foreground">Now: </span>
              <Value>{row.now}</Value>
              <span className="text-muted-foreground"> · PDF: </span>
              <Value>{row.read}</Value>
            </>
          ) : (
            <Value>{row.read}</Value>
          )}
          {row.same && <span className="text-xs italic"> already there</span>}
        </p>
        {row.blocked && <p className="warn-text mt-0.5 text-xs">{row.blocked}</p>}
      </div>
      <span className="text-muted-foreground shrink-0 text-xs">p.{row.page}</span>
    </li>
  )
}

/** A field the PDF does not give has no row; it is said from the reading itself. */
const NotInPdf = ({ label }: { label: string }) => (
  <li className="text-muted-foreground flex items-start gap-2.5 py-1.5 text-sm">
    <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden>
      –
    </span>
    <p className="min-w-0 flex-1">
      {label}: <span className="italic">not in the PDF</span>
    </p>
  </li>
)

/** The request fields in the order the plan gives them, with the reading field each comes from. */
const REQUEST_FIELDS = [
  ['request.buyerStyleRef', 'Buyer style ref', 'styleRef'],
  ['request.season', 'Season', 'season'],
  ['request.garmentCategory', 'Garment category', 'garmentCategory'],
  ['request.brief', 'Brief', 'description'],
] as const

export function ReadRows({
  plan,
  reading,
  specTitle,
  ticked,
  disabled,
  onToggle,
}: {
  plan: FillPlan
  reading: TechPackReading
  /** "round R1, draft": which round's specification the rows would change. */
  specTitle: string
  ticked: Set<string>
  disabled: boolean
  onToggle: (key: string) => void
}) {
  const byKey = new Map(plan.rows.map((r) => [r.key, r]))
  const row = (r: FillRow) => <PlanRow key={r.key} row={r} checked={ticked.has(r.key)} disabled={disabled} onToggle={() => onToggle(r.key)} />
  const request = REQUEST_FIELDS.flatMap(([key, label, field]) => {
    const found = byKey.get(key)
    if (found) return [row(found)]
    // A value the PDF gives that is no row (a garment type that is not in the lists) is on the checklist instead.
    return reading[field]?.value.trim() ? [] : [<NotInPdf key={key} label={label} />]
  })
  const sections: Array<[string, React.ReactNode[]]> = [
    ['Request', request],
    [`Specification (${specTitle})`, plan.rows.filter((r) => r.section === 'SPECIFICATION').map(row)],
    ['Tech pack form (draft)', plan.rows.filter((r) => r.section === 'TECH_PACK').map(row)],
  ]
  return (
    <div className="space-y-4">
      {sections
        .filter(([, items]) => items.length)
        .map(([title, items]) => (
          <section key={title}>
            <h3 className={HEADING}>{title}</h3>
            <ul className="divide-border divide-y">{items}</ul>
          </section>
        ))}
    </div>
  )
}

/** What Fill wrote, from the read's `applied`: read-only. Anything that is not a line of ours is left out. */
export function ReadApplied({ applied, at, by }: { applied: unknown; at: string; by: string | null }) {
  const lines = (Array.isArray(applied) ? applied : []).flatMap((a, i) => {
    const o = a && typeof a === 'object' ? (a as Record<string, unknown>) : {}
    if (typeof o.target !== 'string' || typeof o.now !== 'string') return []
    return [{ key: typeof o.key === 'string' ? o.key : String(i), target: o.target, was: typeof o.was === 'string' ? o.was : null, now: o.now }]
  })
  return (
    <section>
      <h3 className={HEADING}>Filled</h3>
      <p className="text-muted-foreground mt-0.5 text-xs">
        {at}
        {by ? ` · ${by}` : ''}
      </p>
      {lines.length ? (
        <ul className="divide-border mt-1 divide-y">
          {lines.map((l) => (
            <li key={l.key} className="py-1.5 text-sm">
              <span className="font-medium">{l.target}</span>
              <span className="text-muted-foreground"> · </span>
              <Value>{l.now}</Value>
              {l.was && (
                <span className="text-muted-foreground text-xs">
                  {' '}
                  (was: <Value>{l.was}</Value>)
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground mt-1 text-sm">The list of what was written is not kept for this read.</p>
      )}
    </section>
  )
}

/** The kind of Masters record a checklist line is about, from its key. */
function masterLabel(key: string): string {
  const [, kind] = key.split('.')
  const labels: Record<string, string> = {
    garmentType: 'Garment type',
    buyerName: 'Buyer',
    brandName: 'Brand',
    colours: 'Colour',
    sizes: 'Size',
    measurements: 'Measurement',
    materials: 'Material',
  }
  return labels[kind] ?? 'Check'
}

export function ReadChecklist({
  items,
  reading,
  done,
  disabled,
  onToggle,
}: {
  items: ChecklistItem[]
  reading: TechPackReading
  done: Set<string>
  disabled: boolean
  onToggle: (key: string) => void
}) {
  // Sizes and measurements are never written, so they are only ever a line to do in Masters; none read says so.
  const noSizes = !reading.masters.sizes.length && !reading.masters.measurements.length
  if (!items.length && !noSizes) return null
  return (
    <section>
      <h3 className={HEADING}>For you to do in Masters</h3>
      <ul className="divide-border divide-y">
        {items.map((c) => (
          <li key={c.key} className="flex items-start gap-2.5 py-1.5 text-sm">
            <input
              type="checkbox"
              className="accent-primary mt-0.5 h-4 w-4 shrink-0"
              checked={done.has(c.key)}
              disabled={disabled}
              onChange={() => onToggle(c.key)}
              aria-label={`Done: ${masterLabel(c.key)} ${c.text}`}
            />
            <p className={cn('min-w-0 flex-1 break-words', done.has(c.key) && 'text-muted-foreground line-through')}>
              <span className="font-medium">{masterLabel(c.key)}</span>
              <span className="text-muted-foreground"> · </span>
              {c.text}
            </p>
            <span className="text-muted-foreground shrink-0 text-xs">{pageText(c.pages)}</span>
          </li>
        ))}
        {noSizes && <NotInPdf label="Sizes / measurements" />}
      </ul>
    </section>
  )
}
