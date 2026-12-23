'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Copy, Info, Loader2, MinusCircle, Package, Search, Wrench } from 'lucide-react'
import { api, can, type Paginated } from '@/lib/api'
import { cn, formatRupees } from '@/lib/utils'
import { itemShade } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import type { Bom } from './BomFormDialog'

/*
 * Start from an existing BOM (22 Dec 2026, the owner: "users should be able to view the complete BOM details before
 * selecting", "BOMs should be copied intelligently rather than blindly").
 *
 * A list of BOMs on the left — the same garment type's first — and on the right the whole of the one picked: what
 * the copy will do to this style (its colours matched, what is left out, what waits for a variant), then every
 * material, the labour and overheads. Nothing is copied until "Copy into my BOM".
 */

/** One thing the copy will do, said plainly: kept, matched, waiting, left out, or how the costing comes across. */
export interface CopyNote {
  tone: 'ok' | 'warn' | 'drop' | 'info'
  text: string
}
/** What copying a BOM would do to the one being made, worked out by the form, and the copy itself. */
export interface BomCopyPlan {
  notes: CopyNote[]
  /** Why it cannot be copied yet (no style or colours picked), said instead of a silent grey button. */
  blocked?: string
  apply: () => void
}

const coloursOf = (b: Bom) => [...new Set([b.color ?? '', ...(b.colors ?? [])].map((c) => c.trim()).filter(Boolean))]
const STATUS: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}
const th = '!text-foreground/80'
const tight = 'w-px whitespace-nowrap'
const qty = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 4 })

export function BomCopyDialog({
  target,
  initialId,
  excludeId,
  plan,
  onClose,
}: {
  /** The BOM being made: its style, garment type and colours. */
  target: { styleCode: string | null; garment: string | null; colours: string[] }
  /** A BOM to open on (a similar one found on save). */
  initialId?: string | null
  /** The BOM being made, when it is saved already: not offered to itself. */
  excludeId?: string | null
  plan: (bom: Bom) => Promise<BomCopyPlan>
  onClose: () => void
}) {
  const canCost = can('masters', 'approve')
  const [query, setQuery] = useState('')
  const [sameGarment, setSameGarment] = useState(!!target.garment)
  const [withObsolete, setWithObsolete] = useState(false)
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [rows, setRows] = useState<Bom[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(initialId ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copyPlan, setCopyPlan] = useState<BomCopyPlan | null>(null)
  const [planning, setPlanning] = useState(false)

  // The list: searched, the same garment type's (or every one), in use and drafts (or obsolete ones too).
  useEffect(() => {
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      const q = new URLSearchParams({ q: query, page: String(page), limit: '10', status: withObsolete ? 'DRAFT,APPROVED,OBSOLETE' : 'DRAFT,APPROVED' })
      if (sameGarment && target.garment) q.set('garment', target.garment)
      api
        .get<Paginated<Bom>>(`/masters/bom?${q.toString()}`)
        .then((r) => {
          if (!live) return
          const list = r.data.filter((b) => b.id !== excludeId)
          setRows(list)
          setPages(r.pagination.pages)
          setError(null)
          setSelectedId((id) => (id && list.some((b) => b.id === id) ? id : (list[0]?.id ?? id)))
        })
        .catch(() => live && setError('Could not load the BOMs. Try again.'))
        .finally(() => live && setLoading(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, page, sameGarment, withObsolete, target.garment, excludeId])

  // A BOM opened on that is not on this page (a match found on save): fetched on its own.
  const [extra, setExtra] = useState<Bom | null>(null)
  useEffect(() => {
    if (!selectedId || rows.some((b) => b.id === selectedId) || extra?.id === selectedId) return
    api.get<{ data: Bom }>(`/masters/bom/${selectedId}`).then((r) => setExtra(r.data)).catch(() => {})
  }, [selectedId, rows, extra])
  const selected = useMemo(() => rows.find((b) => b.id === selectedId) ?? (extra?.id === selectedId ? extra : null), [rows, selectedId, extra])

  // What copying it would do to this BOM, worked out again whenever another one is picked.
  useEffect(() => {
    if (!selected) {
      setCopyPlan(null)
      return
    }
    let live = true
    setPlanning(true)
    plan(selected)
      .then((p) => live && setCopyPlan(p))
      .catch(() => live && setCopyPlan({ notes: [{ tone: 'warn', text: 'Could not work out the copy. Try again.' }], blocked: 'Could not work out the copy.', apply: () => {} }))
      .finally(() => live && setPlanning(false))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const [tried, setTried] = useState(false)
  const copy = () => {
    if (!copyPlan || planning) return
    if (copyPlan.blocked) {
      setTried(true)
      return
    }
    copyPlan.apply()
  }

  const lines = selected?.lines ?? []
  const byColour = lines.some((l) => (l.colors ?? []).length > 0)
  const costLines = selected?.costLines ?? []

  return (
    <FormFrame
      icon={Copy}
      title="Start from an existing BOM"
      subtitle={
        target.styleCode
          ? `Its materials are matched to ${target.styleCode}'s colours${target.colours.length ? ` (${target.colours.join(', ')})` : ''}; nothing is copied until you say.`
          : 'Pick the style and its colours on the BOM first, so the copy can match them.'
      }
      width="max-w-7xl"
      layer="z-[60]"
      sheet
      primaryInHeader={false}
      onClose={onClose}
      error={error}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      footerNote={tried && copyPlan?.blocked ? <span className="warn-text">{copyPlan.blocked}</span> : selected ? `Copies ${selected.style?.code ?? 'it'} v${selected.version} into the BOM you are making. Yours stays separate.` : 'Pick a BOM on the left.'}
      primary={
        <button type="button" className="btn-primary" onClick={copy} disabled={!selected || planning}>
          {planning ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} Copy into my BOM
        </button>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
        {/* The BOMs to copy from. */}
        <Section icon={Search} title="BOMs">
          <div className="space-y-3">
            <input
              className="form-input"
              placeholder="Style code, name, colour or item"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(1)
              }}
              aria-label="Search BOMs"
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
              {target.garment && (
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" className="accent-primary h-4 w-4" checked={sameGarment} onChange={(e) => (setSameGarment(e.target.checked), setPage(1))} />
                  Only {target.garment}
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" className="accent-primary h-4 w-4" checked={withObsolete} onChange={(e) => (setWithObsolete(e.target.checked), setPage(1))} />
                Obsolete too
              </label>
            </div>
            <div className="space-y-1.5" aria-busy={loading}>
              {loading && !rows.length && (
                <p className="text-muted-foreground flex items-center gap-2 py-2 text-sm">
                  <Loader2 size={14} className="animate-spin" /> Loading…
                </p>
              )}
              {!loading && !rows.length && <p className="text-muted-foreground py-2 text-sm">No BOMs{sameGarment && target.garment ? ` for ${target.garment}` : ''}. {sameGarment && target.garment ? 'Untick the garment type to see every BOM.' : ''}</p>}
              {rows.map((b) => {
                const st = STATUS[b.status] ?? STATUS.DRAFT
                const on = b.id === selectedId
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedId(b.id)}
                    aria-pressed={on}
                    className={cn('w-full rounded-lg border px-3 py-2 text-left transition-colors', on ? 'border-primary bg-primary/5 ring-primary ring-1' : 'border-border hover:border-primary/50 hover:bg-secondary/40')}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold">
                        {b.style?.code} · v{b.version}
                      </span>
                      <span className={cn(st.cls, 'shrink-0')}>{st.label}</span>
                    </span>
                    <span className="text-muted-foreground block truncate text-[13px]">{coloursOf(b).join(', ') || 'No colour'}</span>
                    <span className="text-muted-foreground block text-xs">
                      {(b.lines ?? []).length} materials
                      {b.costPerPiece != null ? ` · ${formatRupees(Number(b.costPerPiece))} a piece` : b.totalCost != null ? ` · material ${formatRupees(Number(b.totalCost))}` : ''}
                    </span>
                  </button>
                )
              })}
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-between text-[13px]">
                <button type="button" className="btn-ghost h-8 px-2" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                  <ChevronLeft size={15} />
                </button>
                <span className="text-muted-foreground">
                  {page} of {pages}
                </span>
                <button type="button" className="btn-ghost h-8 px-2" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
          </div>
        </Section>

        {/* The one picked, in full, and what copying it would do. */}
        <div className="min-w-0 space-y-4">
          {!selected ? (
            <Section icon={Package} title="Its details">
              <p className="text-muted-foreground text-sm">Pick a BOM on the left to see all of it, and what copying it would do.</p>
            </Section>
          ) : (
            <>
              <Section
                icon={CheckCircle2}
                title={`What will be copied into ${target.styleCode ?? 'your BOM'}`}
                actions={planning ? <Loader2 size={15} className="text-muted-foreground animate-spin" /> : undefined}
              >
                <ul className="space-y-1.5 text-sm">
                  {(copyPlan?.notes ?? []).map((n, i) => {
                    const Icon = n.tone === 'ok' ? CheckCircle2 : n.tone === 'warn' ? AlertTriangle : n.tone === 'drop' ? MinusCircle : Info
                    return (
                      <li key={i} className="flex items-start gap-2">
                        <Icon size={15} className={cn('mt-0.5 shrink-0', n.tone === 'ok' ? 'text-emerald-600' : n.tone === 'warn' ? 'text-amber-600' : n.tone === 'drop' ? 'text-muted-foreground' : 'text-primary')} />
                        <span className={n.tone === 'drop' ? 'text-muted-foreground' : 'text-foreground'}>{n.text}</span>
                      </li>
                    )
                  })}
                  {copyPlan?.blocked && (
                    <li className="flex items-start gap-2">
                      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600" />
                      <span className="warn-text font-medium">{copyPlan.blocked}</span>
                    </li>
                  )}
                </ul>
              </Section>

              <Section
                icon={Package}
                title={`${selected.style?.code ?? 'BOM'} · v${selected.version} — materials (${lines.length})`}
                actions={<span className={(STATUS[selected.status] ?? STATUS.DRAFT).cls}>{(STATUS[selected.status] ?? STATUS.DRAFT).label}</span>}
              >
                <div className="space-y-2">
                  <p className="text-muted-foreground text-[13px]">
                    {selected.style?.name} · {coloursOf(selected).join(', ') || 'No colour'}
                    {canCost && selected.costPerPiece != null ? ` · cost ${formatRupees(Number(selected.costPerPiece))} a piece` : ''}
                    {canCost && selected.sellingPrice != null ? ` · price ${formatRupees(Number(selected.sellingPrice))}` : ''}
                  </p>
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="data-table table-compact w-full">
                      <thead>
                        <tr>
                          <th className={cn(th, tight, 'text-center')}>#</th>
                          <th className={cn(th, 'min-w-[12rem]')}>Material</th>
                          {byColour && <th className={cn(th, tight)}>For colour</th>}
                          <th className={cn(th, tight)}>Used by</th>
                          <th className={cn(th, tight, 'text-right')}>Qty / pc</th>
                          <th className={cn(th, tight)}>Unit</th>
                          <th className={cn(th, tight, 'text-right')}>Rate</th>
                          <th className={cn(th, tight, 'text-right')}>Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l, i) => {
                          const shade = itemShade(l.componentItem)
                          const forColours = (l.colors ?? []).join(', ')
                          return (
                            <tr key={l.id ?? i}>
                              <td className="text-muted-foreground text-center">{i + 1}</td>
                              <td>
                                <div className="font-medium">{l.componentItem?.name}</div>
                                <div className="text-muted-foreground text-[13px]">
                                  <span className="font-mono">{l.componentItem?.code}</span>
                                  {shade && ` · ${shade}`}
                                </div>
                              </td>
                              {byColour && (
                                <td className="whitespace-nowrap">
                                  <div className="max-w-[10rem] truncate" title={forColours || 'All colours'}>
                                    {forColours ? <span className="font-semibold">{forColours}</span> : <span className="text-muted-foreground">All colours</span>}
                                  </div>
                                </td>
                              )}
                              <td className="whitespace-nowrap">{l.department?.name ?? <span className="text-muted-foreground">—</span>}</td>
                              <td className="whitespace-nowrap text-right">{qty(l.qtyPerUnit)}</td>
                              <td className="whitespace-nowrap">{l.componentItem?.uom?.symbol ?? '—'}</td>
                              <td className="whitespace-nowrap text-right">{l.unitCost == null ? '—' : formatRupees(Number(l.unitCost))}</td>
                              <td className="whitespace-nowrap text-right font-semibold">{l.totalCost == null ? '—' : formatRupees(Number(l.totalCost))}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </Section>

              {canCost && costLines.length > 0 && (
                <Section icon={Wrench} title={`Labour, job work and overheads (${costLines.length})`}>
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="data-table table-compact w-full">
                      <thead>
                        <tr>
                          <th className={cn(th, 'min-w-[10rem]')}>Cost</th>
                          <th className={cn(th, tight)}>Type</th>
                          <th className={cn(th, tight)}>Department</th>
                          <th className={cn(th, tight)}>Charged as</th>
                          <th className={cn(th, tight, 'text-right')}>Per piece</th>
                        </tr>
                      </thead>
                      <tbody>
                        {costLines.map((c, i) => (
                          <tr key={c.id ?? i}>
                            <td className="font-medium">{c.name}</td>
                            <td className="whitespace-nowrap">{c.kind === 'LABOUR' ? 'Labour' : c.kind === 'JOB_WORK' ? 'Job work' : 'Overhead'}</td>
                            <td className="whitespace-nowrap">{c.department?.name ?? <span className="text-muted-foreground">—</span>}</td>
                            <td className="whitespace-nowrap">{c.basis === 'PERCENT' ? `${Number(c.value)}% of material + labour + job work` : '₹ per piece'}</td>
                            <td className="whitespace-nowrap text-right font-semibold">{formatRupees(Number(c.amount))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Section>
              )}
            </>
          )}
        </div>
      </div>
    </FormFrame>
  )
}
