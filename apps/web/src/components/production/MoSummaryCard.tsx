'use client'

import { CalendarDays, Factory, Route, Shirt, StickyNote } from 'lucide-react'
import { RowPanel } from '@/components/tables/RowPanel'

/**
 * A manufacturing order's preview, before it is saved (17 Dec 2026, preview
 * before save; redesigned 18 Dec 2026 for detail and width). There is no
 * printed sheet for an order — unlike a challan or a slip, nobody carries
 * this to a till or hands it to a transporter — so this is a plain on-screen
 * card, not a document: no letterhead, no "copy". It draws at its own width
 * (`plain` on PreviewConfirmDialog), not squeezed onto an A4 canvas and
 * scaled down, so it reads as fully as the rest of the app's own windows.
 * Still the same rules: shown inside PreviewConfirmDialog, closed either way
 * by Back to Edit or Confirm & Save.
 */

interface Size {
  size: { code: string }
  qty: number
}

interface Line {
  id: string
  style: { code: string; name: string }
  color: string | null
  totalQty: number
  sizes: Size[]
  /** The finished-good item this line makes — the order's own, or the style's matching colour. */
  itemCode: string | null
  itemName: string | null
  bom: { version: string; status: string } | null
}

export interface MoSummary {
  mo: {
    moNumber: string
    status: 'DRAFT' | 'RELEASED' | 'CUTTING' | 'STITCHING' | 'FINISHING' | 'QC' | 'PACKING' | 'COMPLETED' | 'CLOSED'
    totalPlannedQty: number
    plannedStartDate: string | null
    plannedEndDate: string | null
    notes: string | null
    purpose: 'ORDER' | 'STOCK' | 'SAMPLE' | 'CUSTOMER'
    brand: { name: string }
    outsideBrand: { name: string } | null
    customer: { name: string } | null
    so: { soNumber: string; customer: { name: string } } | null
    routing: { code: string; name: string } | null
    isJobWork: boolean
    lines: Line[]
  }
  /** What changed, in the owner's own words (moChanges) — editing a draft only. */
  changes: string[] | null
  /** Whether Confirm & Save also releases it to the floor. */
  willRelease: boolean
}

const fmt = (n: number) => n.toLocaleString('en-IN')
const dateFmt = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null)

const BOM_BADGE: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'BOM approved', cls: 'badge-success' },
  DRAFT: { label: 'BOM draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'BOM outdated', cls: 'badge-neutral' },
}

/** One fact in the details grid: a small label over a bold value. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{label}</div>
      <div className="text-foreground mt-0.5 text-sm font-medium">{children}</div>
    </div>
  )
}

export function MoSummaryCard({ data }: { data: MoSummary }) {
  const { mo, changes, willRelease } = data
  const madeFor = mo.so
    ? `${mo.so.soNumber} · ${mo.so.customer.name}`
    : mo.purpose === 'CUSTOMER' && mo.customer
      ? `${mo.customer.name}${mo.isJobWork ? ' (their material)' : ''}`
      : mo.purpose === 'SAMPLE'
        ? 'Samples'
        : 'Stock'

  return (
    <div className="space-y-4 p-1 text-left sm:p-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-foreground text-xl font-semibold tracking-tight">{mo.moNumber}</div>
          <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="inline-flex items-center gap-1.5">
              <Factory size={13} className="shrink-0" />
              {mo.brand.name}
              {mo.outsideBrand ? ` · for ${mo.outsideBrand.name}` : ''}
            </span>
            {mo.isJobWork && <span className="badge-neutral">Customer&apos;s material</span>}
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${willRelease || mo.status !== 'DRAFT' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'}`}
        >
          {willRelease ? 'Will be released to the floor' : mo.status === 'DRAFT' ? 'Stays a draft' : mo.status}
        </span>
      </div>

      <div className="rounded-xl border border-border bg-card p-4">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
          <Fact label="Made for">{madeFor}</Fact>
          <Fact label="Total pieces">{fmt(mo.totalPlannedQty)}</Fact>
          <Fact label="Dates">
            <span className="inline-flex items-center gap-1.5 font-normal text-foreground">
              <CalendarDays size={13} className="text-muted-foreground shrink-0" />
              {dateFmt(mo.plannedStartDate) ?? '—'} to {dateFmt(mo.plannedEndDate) ?? '—'}
            </span>
          </Fact>
          <Fact label="Routing">
            {mo.routing ? (
              <span className="inline-flex items-center gap-1.5 font-normal text-foreground">
                <Route size={13} className="text-muted-foreground shrink-0" />
                {mo.routing.code} — {mo.routing.name}
              </span>
            ) : (
              <span className="font-normal text-muted-foreground">Not set yet</span>
            )}
          </Fact>
        </div>
      </div>

      <RowPanel icon={Shirt} title="Lines" note={`${mo.lines.length} ${mo.lines.length === 1 ? 'line' : 'lines'}`}>
        {/* No container to hide a column in on a narrow screen (this card stands
            alone, unlike the list's table) — every column stays, reached by a
            sideways scroll instead. */}
        <div className="overflow-x-auto">
          <table className="subtable w-full">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className="whitespace-nowrap">Style</th>
                <th className="whitespace-nowrap">Colour</th>
                <th className="whitespace-nowrap">Item</th>
                <th className="whitespace-nowrap">BOM</th>
                <th className="whitespace-nowrap">Sizes</th>
                <th className="whitespace-nowrap text-right">Planned</th>
              </tr>
            </thead>
            <tbody>
              {mo.lines.map((l) => {
                const bom = l.bom ? BOM_BADGE[l.bom.status] : null
                return (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap">
                      <div className="text-foreground font-mono">{l.style.code}</div>
                      <div className="text-muted-foreground text-[10px]">{l.style.name}</div>
                    </td>
                    <td className="text-foreground whitespace-nowrap">{l.color ?? <span className="text-muted-foreground">—</span>}</td>
                    <td className="whitespace-nowrap">
                      {l.itemCode ? (
                        <>
                          <div className="text-foreground font-mono">{l.itemCode}</div>
                          <div className="text-muted-foreground text-[10px]">{l.itemName}</div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">No item set</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      {bom ? (
                        <span className={bom.cls}>
                          {bom.label} v{l.bom!.version}
                        </span>
                      ) : (
                        <span className="warn-text">No BOM yet</span>
                      )}
                    </td>
                    <td className="text-muted-foreground whitespace-nowrap text-xs">
                      {l.sizes.length ? l.sizes.map((s) => `${s.size.code}: ${fmt(s.qty)}`).join(' · ') : '—'}
                    </td>
                    <td className="text-foreground whitespace-nowrap text-right font-medium tabular-nums">{fmt(l.totalQty)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </RowPanel>

      {mo.notes && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <StickyNote size={13} /> Note
          </div>
          {mo.notes}
        </div>
      )}

      {changes && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What changes</div>
          {changes.length ? (
            <ul className="list-disc space-y-0.5 pl-4">
              {changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">Nothing changed.</span>
          )}
        </div>
      )}
    </div>
  )
}
