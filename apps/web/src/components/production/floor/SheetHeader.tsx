'use client'

import { FileText, Pencil } from 'lucide-react'
import { cn, formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { holderOf, isCheck, lotOf, pcs, refNo, type FlowStep, type JobCardDetail } from './types'
import { moWithRef } from '@/components/production/moRef'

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
  const cutting = d.steps.find((s) => s.kind === 'CUTTING')
  const cut = cutting?.figures?.completed ?? 0
  const lot = lotOf(d)
  const atCutting = step?.kind === 'CUTTING'
  const colour = d.line?.color ?? ''
  const so = d.mo.so
  // The numbers already given by name; another field with one of them is left out.
  const key = (v: string) => v.trim().toLowerCase()
  const shown = new Set([c.jobCardNumber, d.mo.moNumber, so?.soNumber, c.so?.customerPORef].filter((v): v is string => !!v?.trim()).map(key))
  const extra = (v: string | null | undefined) => {
    if (!v?.trim() || shown.has(key(v))) return null
    shown.add(key(v))
    return v.trim()
  }
  const orderNo = extra(c.orderNo)
  const projectId = extra(c.projectId)
  // The paper's ref no. joins the order no., project ID and design no.: shown only when it says more than they do.
  const ref = refNo(c)
  const refShown = ref.split('/').every((part) => shown.has(key(part)) || key(part) === key(c.designNo ?? '')) ? null : ref
  const due = (() => {
    if (!c.due)
      return (
        <span className="text-muted-foreground">
          No due date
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
    const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())
    const left = Math.round((day(new Date(c.due)) - day(new Date())) / 86_400_000)
    return (
      <>
        {formatDate(c.due)}{' '}
        <span className={left < 0 ? 'text-red-500' : 'text-muted-foreground'}>
          · {left < 0 ? `${-left} ${left === -1 ? 'day' : 'days'} late` : left === 0 ? 'today' : `${left} ${left === 1 ? 'day' : 'days'} left`}
        </span>
      </>
    )
  })()
  // The fabric's name without its colour and design no.: each has a row of its own.
  const fabric = c.fabricQuality
    ? c.fabricQuality
        .split(' · ')
        .filter((p) => !/^(colour|design no):/i.test(p.trim()))
        .join(' · ')
    : null
  const fabricDesign = c.fabricQuality?.split(' · ').find((p) => /^design no:/i.test(p.trim()))?.replace(/^design no:\s*/i, '').trim() ?? ''
  /*
   * Two colours, each named (22 Dec 2026, the owner: "WHITE belongs to fabric colour or style colour?"): the
   * garment's (the style's colour this work card makes) and the fabric's (the fabric item's own). A fabric of
   * another colour on this colour's line (a BOM still "all colours") is said on the fabric's colour.
   */
  const fabricColour = fabricColours?.trim() || (c.fabricQuality?.split(' · ').find((p) => /^colour:/i.test(p.trim()))?.replace(/^colour:\s*/i, '').trim() ?? '')
  const otherColour = !!colour && !!fabricColour && !fabricColour.split(',').some((x) => key(x) === key(colour))
  const fabricShown = fabric ? (
    <span className="block whitespace-normal">
      {fabricCodes ? `${fabricCodes} · ` : ''}
      {fabric}
    </span>
  ) : null
  const fabricColourShown = !fabricColour ? (
    <span className="text-muted-foreground">Not given on the fabric</span>
  ) : otherColour ? (
    <span className="warn-text font-semibold" title="Set the BOM's fabric by colour if this is not meant">
      {fabricColour}, not the garment&apos;s {colour}
    </span>
  ) : (
    fabricColour
  )
  const style = d.line ? `${d.line.style.code} · ${d.line.style.name}` : null
  const description = c.description?.trim() && ![d.line?.style.name, d.line?.style.code].some((v) => v && key(v) === key(c.description!)) ? c.description.trim() : null
  const num = (v: number, places: number) => v.toLocaleString('en-IN', { maximumFractionDigits: places })
  const holder = step ? holderOf(step) : null
  /** A row: its name, its value, and where the value comes from (shown on pointing at the row). */
  type Fact = [string, React.ReactNode, string?]
  const facts = (list: Array<Fact | null | false>) => list.filter((f): f is Fact => !!f && f[1] != null && f[1] !== '')
  const none = (text: string) => <span className="text-muted-foreground font-normal">{text}</span>
  const groups: Array<{ title: string; facts: Fact[] }> = [
    {
      title: 'Order',
      facts: facts([
        ['Work card', c.jobCardNumber, "Made when the order's stages were loaded: the order's number, then JC and this colour's number"],
        ['Manufacturing order', moWithRef(d.mo), 'The manufacturing order this work card is for'],
        ['Sales order', so ? `${so.soNumber} · ${so.customer.name}${so.isJobWork ? ' · job work' : ''}` : none('None, made for stock'), 'The sales order the manufacturing order is linked to'],
        !!c.so?.customerPORef?.trim() && ['Buyer PO', c.so.customerPORef.trim(), "The customer's PO no. on the sales order"],
        !!orderNo && ['Order no.', orderNo, "Typed in the order's details (shown only when it is not the order's own number)"],
        !!projectId && ['Project ID', projectId, "Typed in the order's details (shown only when it is not the order's own number)"],
        !!refShown && ['Ref no.', refShown, 'Order no. / project ID / print, as printed on the paper sheet'],
        ['Due', due, "The order's planned end date, set in the order's details"],
      ]),
    },
    {
      title: 'Style & fabric',
      facts: facts([
        ['Style', style ?? '—', "The style on the order's line: its code and name"],
        !!description && ['Description', description, "The sales order line's description; for an order without one, the style's category"],
        ['Garment colour', colour || '—', 'The colour of the order line this work card makes'],
        ['Fabric', fabricShown ?? none('Not on the BOM'), "The fabric on the style's BOM for this colour (code: the fabric issued to the order)"],
        !!fabric && ['Fabric colour', fabricColourShown, "The fabric item's own colour, in Masters → Items"],
        [
          'Print / design',
          c.designNo?.trim() ? (
            c.designNo.trim()
          ) : fabricDesign ? (
            <>
              {fabricDesign} {none("· the fabric's design no.")}
            </>
          ) : (
            none('Not given')
          ),
          "The print name on the sales order line, or typed in the order's details; else the fabric's own design no.",
        ],
        [
          'Lot no.',
          lot ? lot.lot : none('Not given yet'),
          lot?.fromLays
            ? 'As written on the lays issued for cutting'
            : 'The lot on the fabric rolls issued to the order, or typed on a lay when it is issued to the cutting contractor',
        ],
        !!c.notes?.trim() && ['Note', c.notes.trim(), "The order's note, or typed in the order's details"],
      ]),
    },
    {
      title: atCutting ? 'Cutting plan' : step ? 'This stage' : 'Quantities',
      facts: facts([
        // Who does it, only when that is not just the stage's own name.
        !!step && !!holder && key(holder) !== key(step.name) && ['Done by', `${holder}${step.execution === 'OUTSOURCED' ? ' · outside unit' : ''}`, "The stage's outside unit, contractor or department, from the routing"],
        // The tiles above give the order qty and the cut at cutting; elsewhere they give the stage's own figures.
        !atCutting && ['Order qty', `${pcs(d.line?.totalQty ?? 0)} pcs`, "This colour's pieces on the order"],
        !atCutting && ['Cut', `${pcs(cut)} pcs`, 'Pieces cut so far, from the cutting sheet'],
        ['Fabric needed', c.meters != null ? `${num(c.meters, 3)} ${fabricUnit || 'm'}${c.average != null ? ` · ${num(c.average, 4)} ${fabricUnit || 'm'} a piece` : ''}` : '—', "The BOM's fabric for one piece (with its wastage) × this colour's pieces"],
        ['Ratio', c.ratio ? c.ratio.replace(/\s+/g, ' · ') : '—', "This colour's sizes in their smallest whole ratio, from the order"],
      ]),
    },
  ]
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
              {g.facts.map(([label, value, source]) => (
                <div key={label} className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-baseline gap-3" title={source ? `${label}: ${source}` : undefined}>
                  <dt className="text-muted-foreground">{label}</dt>
                  {/* Cut short to fit, in full on hover. */}
                  <dd className="text-foreground truncate font-medium" title={typeof value === 'string' ? value : undefined}>
                    {value}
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
          { label: check ? 'Passed' : 'Processed', value: f?.completed ?? 0, tone: 'primary' },
          { label: step.last ? 'Into finished goods' : 'Sent on', value: step.last ? (f?.packed ?? 0) : (f?.sentOn ?? 0) },
          { label: outside ? 'With the unit' : 'In hand', value: outside ? (f?.atVendor ?? 0) : (f?.inHand ?? 0) + (f?.waiting ?? 0) },
          { label: check ? 'Failed / damaged' : 'Damaged', value: (f?.damaged ?? 0) + (f?.rejected ?? 0), tone: 'warn' },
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
