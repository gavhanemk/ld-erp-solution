'use client'

import { type ReactNode } from 'react'
import { ClipboardCheck, ClipboardList, Clock, Loader2, Package, Send } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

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
 * Laid out as the purchase windows are (29 Dec 2026, the owner: "structured professional elegant"): the receipt's
 * facts, its items in a table, then the two choices — each still hands it over with one press.
 */
export interface HandOverSummary {
  customer: string
  /** Their challan (D.C.) number, as typed. */
  challan: string
  store: string
  lines: number
  /** What was received, a figure per unit: "2,000 mtr", "50 pcs". */
  received: string[]
  /** Each line going: its item, packages and quantities. */
  items?: Array<{ no: string; name: string; code: string; packages: number; packUnit: string; challan: number; received: number; unit: string }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
/** "2 rolls", "1 roll", "3 boxes": the package unit in words, plural when more than one. */
const packWords = (n: number, unit: string) => {
  const w = (unit || 'package').toLowerCase()
  return `${n} ${n === 1 || /s$/.test(w) ? w : /(x|ch|sh)$/.test(w) ? `${w}es` : `${w}s`}`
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
  const choice = (key: 'now' | 'later', icon: ReactNode, title: string, text: string, onClick: () => void, disabled: boolean, note?: string) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || !!busy}
      autoFocus={key === 'now' ? !disabled : !canQcNow}
      aria-describedby={note ? `hand-over-${key}-note` : undefined}
      className="border-border bg-card hover:border-primary hover:bg-primary/5 focus-visible:border-primary focus-visible:ring-primary/30 flex h-full w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-card"
      data-hand-over={key}
    >
      <span className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
        {busy === key ? <Loader2 size={18} className="text-primary animate-spin" /> : icon}
      </span>
      <span className="min-w-0">
        <span className="text-foreground block font-semibold">{title}</span>
        <span className="text-muted-foreground mt-0.5 block text-[13px] leading-snug">{text}</span>
        {note && (
          <span id={`hand-over-${key}-note`} className="warn-text mt-1 block text-xs">
            {note}
          </span>
        )}
      </span>
    </button>
  )

  const fact = (label: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground mt-1 break-words font-semibold">{value}</dd>
    </div>
  )
  const items = summary?.items ?? []
  const anyPackages = items.some((x) => x.packages > 0)
  const anyChallan = items.some((x) => x.challan > 0)

  return (
    <FormFrame
      icon={Send}
      title={`Hand over for QC${grnNumber ? ` · ${grnNumber}` : ''}`}
      subtitle="Check what goes, then choose when it is checked."
      width="max-w-3xl"
      sheet
      layer="z-[60]"
      primary={null}
      primaryInHeader={false}
      primaryInFooter={false}
      footer={
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={!!busy}>
          Cancel
        </button>
      }
      footerNote="On hold, not in stock, until QC has checked it and it is approved."
      onClose={onCancel}
      busy={!!busy}
    >
      {summary && (
        <Section icon={ClipboardList} title="Receipt">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-3">
            {fact('Customer', summary.customer || '—')}
            {fact('Their challan', summary.challan || '—')}
            {fact('Into store', summary.store || '—')}
          </dl>
        </Section>
      )}

      {items.length > 0 && (
        <Section icon={Package} title="Items" actions={<span className="text-muted-foreground text-xs">{summary!.lines === 1 ? '1 line' : `${summary!.lines} lines`}</span>}>
          <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
            <table className="sheet-table w-full text-sm tabular-nums" data-hand-over-items>
              <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-left font-semibold">#</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Item</th>
                  {anyPackages && <th className="w-28 px-3 py-2.5 text-right font-semibold">Packages</th>}
                  {anyChallan && <th className="w-32 px-3 py-2.5 text-right font-semibold">Their challan</th>}
                  <th className="w-32 px-3 py-2.5 text-right font-semibold">Received</th>
                </tr>
              </thead>
              <tbody>
                {items.map((x) => (
                  <tr key={x.no} className="border-border border-t">
                    <td className="text-muted-foreground px-3 py-2.5">{x.no}</td>
                    <td className="px-3 py-2.5">
                      <div className="text-foreground font-semibold">{x.name}</div>
                      {x.code && <div className="text-muted-foreground font-mono text-[11px]">{x.code}</div>}
                    </td>
                    {anyPackages && (
                      <td className="px-3 py-2.5 text-right">
                        {x.packages > 0 ? (
                          <>
                            {x.packages} <span className="text-muted-foreground text-xs">{packWords(x.packages, x.packUnit).replace(/^\d+ /, '')}</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    )}
                    {anyChallan && (
                      <td className="px-3 py-2.5 text-right">
                        {x.challan > 0 ? (
                          <>
                            {fmt(x.challan)} <span className="text-muted-foreground text-xs">{x.unit}</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    )}
                    <td className="text-foreground px-3 py-2.5 text-right font-semibold">
                      {fmt(x.received)} <span className="text-muted-foreground text-xs font-normal">{x.unit}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-border bg-secondary/40 border-t">
                  <td className="text-foreground px-3 py-2 font-semibold" colSpan={2 + (anyPackages ? 1 : 0) + (anyChallan ? 1 : 0)}>
                    Total received
                  </td>
                  <td className="text-foreground px-3 py-2 text-right font-semibold">{summary!.received.length ? summary!.received.join(' · ') : '—'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {/* On a phone: a card an item, its figures under it. */}
          <ul className="space-y-2 sm:hidden">
            {items.map((x) => (
              <li key={x.no} className="border-border rounded-lg border p-3">
                <div className="text-foreground font-semibold">
                  {x.no}. {x.name}
                </div>
                {x.code && <div className="text-muted-foreground font-mono text-[11px]">{x.code}</div>}
                <div className="text-muted-foreground mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-sm tabular-nums">
                  {x.packages > 0 && <span>{packWords(x.packages, x.packUnit)}</span>}
                  {x.challan > 0 && (
                    <span>
                      Their challan {fmt(x.challan)} {x.unit}
                    </span>
                  )}
                  <span className="text-foreground font-semibold">
                    Received {fmt(x.received)} {x.unit}
                  </span>
                </div>
              </li>
            ))}
            <li className="text-foreground px-1 text-sm font-semibold">Total received: {summary!.received.join(' · ') || '—'}</li>
          </ul>
        </Section>
      )}

      <Section icon={ClipboardCheck} title="When is it checked?">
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
          {choice('later', <Clock size={18} className="text-primary" />, 'QC later', 'Hand it over; it waits in the list as “QC pending” for whoever does QC.', onLater, false)}
        </div>
      </Section>
    </FormFrame>
  )
}
