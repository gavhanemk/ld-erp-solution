'use client'

import { FileText } from 'lucide-react'
import { cn, formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { isCheck, lotOf, pcs, refNo, type FlowStep, type JobCardDetail } from './types'
import { moWithRef } from '@/components/production/moRef'

/**
 * The top of a department's sheet, as the paper ones had it: the order and
 * its references, the fabric, colour and design, metres, average and ratio,
 * and the quantities ordered and cut. Read from the job card.
 *
 * In three groups side by side (19 Dec 2026, the owner: "structured… like
 * standard ERP"): the order, the style and its fabric, and the stage and its
 * quantities — every field the paper had, none left out. Folds away.
 */
export function SheetHeader({ d, step }: { d: JobCardDetail; step?: FlowStep }) {
  const c = d.card
  const cutting = d.steps.find((s) => s.kind === 'CUTTING')
  const cut = cutting?.figures?.completed ?? 0
  const lot = lotOf(d)
  const groups: Array<{ title: string; facts: Array<[string, React.ReactNode]> }> = [
    {
      title: 'Order',
      facts: [
        ['Work card', <span key="jc" className="font-mono">{c.jobCardNumber}</span>],
        ['Ref no.', <span key="ref" className="font-mono">{refNo(c)}</span>],
        ['Order no.', c.orderNo ?? c.so?.customerPORef ?? '—'],
        ['Project ID', c.projectId ?? '—'],
        ['Order', `${moWithRef(d.mo)}${d.mo.so ? ` · ${d.mo.so.soNumber} · ${d.mo.so.customer.name}` : ''}`],
        ['Order due', c.due ? formatDate(c.due) : '—'],
      ],
    },
    {
      title: 'Style & fabric',
      facts: [
        ['Style', d.line ? `${d.line.style.code} · ${d.line.style.name}` : '—'],
        ['Description', c.description ?? '—'],
        ['Fabric quality', c.fabricQuality ?? '—'],
        ['Colour', d.line?.color || '—'],
        ['Print / design', c.designNo ?? '—'],
        ['Lot no.', lot ? <span key="lot" title={lot.fromLays ? 'As written on the lays issued for cutting' : undefined}>{lot.lot}</span> : '—'],
      ],
    },
    {
      title: step ? 'Stage & quantities' : 'Quantities',
      facts: [
        ...(step ? ([['Department', `${step.department.name}${step.execution === 'OUTSOURCED' ? ' · outside unit' : ''}`]] as Array<[string, React.ReactNode]>) : []),
        ['Order qty', `${pcs(d.line?.totalQty ?? 0)} pcs`],
        ['Cutting qty', `${pcs(cut)} pcs`],
        ['Metres', c.meters != null ? c.meters.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'],
        ['Average', c.average != null ? `${c.average.toLocaleString('en-IN', { maximumFractionDigits: 4 })} m/pc` : '—'],
        ['Ratio', c.ratio ?? '—'],
      ],
    },
  ]
  return (
    <Section
      icon={FileText}
      title="Work card details"
      foldable
      // Folded on a phone, so the figures, the next action and the tabs come first; open on a desk.
      openByDefault={typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches}
      summary={[c.jobCardNumber, d.line ? `${d.line.style.code} ${d.line.color}` : null, c.fabricQuality].filter(Boolean).join(' · ')}
    >
      <div className="grid gap-x-8 gap-y-4 md:grid-cols-3">
        {groups.map((g) => (
          <div key={g.title} className="min-w-0">
            <p className="text-muted-foreground border-border mb-2 border-b pb-1 text-[11px] font-semibold uppercase tracking-wide">{g.title}</p>
            <dl className="space-y-1.5 text-xs">
              {g.facts.map(([label, value]) => (
                <div key={label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  {/* Cut short to fit, in full on hover: a fabric quality now carries its design and colour. */}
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
          <div className="text-muted-foreground text-[11px] leading-tight">{t.label}</div>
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
      <table className="data-table w-full">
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
            const cls = r.tone === 'muted' ? 'text-muted-foreground' : r.tone === 'primary' ? 'text-primary' : r.tone === 'warn' ? 'warn-text' : ''
            const shown = (v: number) => (r.signed ? (v > 0 ? `+${pcs(v)}` : v < 0 ? `−${pcs(-v)}` : '—') : v ? pcs(v) : '—')
            return (
              <tr key={r.label}>
                <td className={`whitespace-nowrap text-xs font-medium ${cls}`}>{r.label}</td>
                {values.map((v, i) => (
                  <td key={sizes[i].id} className={`text-right text-xs tabular-nums ${cls}`}>
                    {shown(v)}
                  </td>
                ))}
                <td className={`text-right text-xs font-semibold tabular-nums ${cls}`}>{r.signed ? shown(total) : pcs(total)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
