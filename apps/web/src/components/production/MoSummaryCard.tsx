'use client'

/**
 * A manufacturing order's preview, before it is saved (17 Dec 2026, preview
 * before save). There is no printed sheet for an order — unlike a challan or
 * a slip, nobody carries this to a till or hands it to a transporter — so
 * this is a plain on-screen card, not a document: no letterhead, no "copy".
 * Still the same window and the same rules: shown inside PreviewConfirmDialog,
 * closed either way by Back to Edit or Confirm & Save.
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
  soLine: { item: { code: string; name: string } } | null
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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium text-foreground">{children}</span>
    </div>
  )
}

export function MoSummaryCard({ data }: { data: MoSummary }) {
  const { mo, changes, willRelease } = data
  const madeFor = mo.so
    ? `${mo.so.soNumber} · ${mo.so.customer.name}`
    : mo.purpose === 'CUSTOMER' && mo.customer
      ? `${mo.customer.name}${mo.isJobWork ? " (their material)" : ''}`
      : mo.purpose === 'SAMPLE'
        ? 'Samples'
        : 'Stock'

  return (
    <div className="mx-auto max-w-xl space-y-4 p-4 text-left">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-lg font-semibold text-foreground">{mo.moNumber}</div>
          <div className="text-sm text-muted-foreground">
            {mo.brand.name}
            {mo.outsideBrand ? ` · for ${mo.outsideBrand.name}` : ''}
          </div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${willRelease || mo.status !== 'DRAFT' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'}`}>
          {willRelease ? 'Will be released to the floor' : mo.status === 'DRAFT' ? 'Stays a draft' : mo.status}
        </span>
      </div>

      <div className="rounded-xl border border-border bg-card p-3">
        <Row label="Made for">{madeFor}</Row>
        <Row label="Total pieces">{fmt(mo.totalPlannedQty)}</Row>
        {(mo.plannedStartDate || mo.plannedEndDate) && (
          <Row label="Dates">
            {dateFmt(mo.plannedStartDate) ?? '—'} to {dateFmt(mo.plannedEndDate) ?? '—'}
          </Row>
        )}
        <Row label="Routing">{mo.routing ? `${mo.routing.code} — ${mo.routing.name}` : <span className="font-normal text-muted-foreground">Not set yet</span>}</Row>
      </div>

      <div className="rounded-xl border border-border bg-card">
        <div className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {mo.lines.length} {mo.lines.length === 1 ? 'line' : 'lines'}
        </div>
        <div className="divide-y divide-border">
          {mo.lines.map((l) => (
            <div key={l.id} className="px-3 py-2">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium text-foreground">
                  {l.style.code} · {l.style.name}
                  {l.color ? ` — ${l.color}` : ''}
                </span>
                <span className="font-semibold text-foreground">{fmt(l.totalQty)} pcs</span>
              </div>
              {l.sizes.length > 0 && (
                <div className="mt-1 text-xs text-muted-foreground">{l.sizes.map((s) => `${s.size.code}: ${fmt(s.qty)}`).join(' · ')}</div>
              )}
              <div className="mt-1 text-xs text-muted-foreground">
                {l.soLine ? `Against ${l.soLine.item.code}` : null}
                {l.bom ? `${l.soLine ? ' · ' : ''}BOM v${l.bom.version}${l.bom.status !== 'APPROVED' ? ` (${l.bom.status.toLowerCase()})` : ''}` : ' · No BOM yet'}
              </div>
            </div>
          ))}
        </div>
      </div>

      {mo.notes && (
        <div className="rounded-xl border border-border bg-card p-3 text-sm">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Note</div>
          {mo.notes}
        </div>
      )}

      {changes && (
        <div className="rounded-xl border border-border bg-card p-3 text-sm">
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
