'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Copy, Info, ListOrdered, Loader2, MinusCircle, Search } from 'lucide-react'
import { api, type Paginated } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import type { CopyNote } from './BomCopyDialog'
import type { Routing } from './RoutingFormDialog'

/*
 * Start from an existing routing (22 Dec 2026, the owner: "users should be able to view the complete routing details
 * before selecting", "routing should be copied intelligently rather than blindly"). The same window as the BOM's:
 * routings on the left — the same garment type's first — and on the right the one picked in full, with what
 * copying it would do to this routing. Nothing is copied until "Copy into my routing".
 */

/** What copying a routing would do to the one being made, worked out by the form, and the copy itself. */
export interface RoutingCopyPlan {
  notes: CopyNote[]
  apply: () => void
}

const th = '!text-foreground/80'
const tight = 'w-px whitespace-nowrap'
/** Who follows it: one style, a garment type's styles, or any style. */
const targetOf = (r: Routing) => (r.style ? `${r.style.code} only` : r.category ? `Every ${r.category} style` : 'Any style')

export function RoutingCopyDialog({
  target,
  initialId,
  excludeId,
  plan,
  onClose,
}: {
  /** The routing being made: who it is for, and its garment type. */
  target: { label: string | null; garment: string | null }
  initialId?: string | null
  excludeId?: string | null
  plan: (r: Routing) => Promise<RoutingCopyPlan>
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [sameGarment, setSameGarment] = useState(!!target.garment)
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [rows, setRows] = useState<Routing[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(initialId ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copyPlan, setCopyPlan] = useState<RoutingCopyPlan | null>(null)
  const [planning, setPlanning] = useState(false)

  useEffect(() => {
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      const q = new URLSearchParams({ q: query, page: String(page), limit: '10' })
      if (sameGarment && target.garment) q.set('garment', target.garment)
      api
        .get<Paginated<Routing>>(`/masters/routings?${q.toString()}`)
        .then((r) => {
          if (!live) return
          const list = r.data.filter((x) => x.id !== excludeId)
          setRows(list)
          setPages(r.pagination.pages)
          setError(null)
          setSelectedId((id) => (id && list.some((x) => x.id === id) ? id : (list[0]?.id ?? id)))
        })
        .catch(() => live && setError('Could not load the routings. Try again.'))
        .finally(() => live && setLoading(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, page, sameGarment, target.garment, excludeId])

  // A routing opened on that is not on this page (a match found on save): fetched on its own.
  const [extra, setExtra] = useState<Routing | null>(null)
  useEffect(() => {
    if (!selectedId || rows.some((x) => x.id === selectedId) || extra?.id === selectedId) return
    api.get<{ data: Routing }>(`/masters/routings/${selectedId}`).then((r) => setExtra(r.data)).catch(() => {})
  }, [selectedId, rows, extra])
  const selected = useMemo(() => rows.find((x) => x.id === selectedId) ?? (extra?.id === selectedId ? extra : null), [rows, selectedId, extra])

  useEffect(() => {
    if (!selected) {
      setCopyPlan(null)
      return
    }
    let live = true
    setPlanning(true)
    plan(selected)
      .then((p) => live && setCopyPlan(p))
      .catch(() => live && setCopyPlan({ notes: [{ tone: 'warn', text: 'Could not work out the copy. Try again.' }], apply: () => {} }))
      .finally(() => live && setPlanning(false))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const steps = [...(selected?.steps ?? [])].sort((a, b) => a.sequence - b.sequence)
  const minutes = steps.reduce((t, s) => t + (Number(s.smv) || 0), 0)

  return (
    <FormFrame
      icon={Copy}
      title="Start from an existing routing"
      subtitle="See a routing in full and what copying it would do to yours. Nothing is copied until you say."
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
      footerNote={selected ? `Copies ${selected.code} v${selected.version} into the routing you are making. Yours stays separate.` : 'Pick a routing on the left.'}
      primary={
        <button type="button" className="btn-primary" onClick={() => copyPlan?.apply()} disabled={!selected || planning || !copyPlan}>
          {planning ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} Copy into my routing
        </button>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <Section icon={Search} title="Routings">
          <div className="space-y-3">
            <input
              className="form-input"
              placeholder="Name, style, garment type or process"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(1)
              }}
              aria-label="Search routings"
            />
            {target.garment && (
              <label className="flex cursor-pointer items-center gap-1.5 text-[13px]">
                <input type="checkbox" className="accent-primary h-4 w-4" checked={sameGarment} onChange={(e) => (setSameGarment(e.target.checked), setPage(1))} />
                Only {target.garment}
              </label>
            )}
            <div className="space-y-1.5" aria-busy={loading}>
              {loading && !rows.length && (
                <p className="text-muted-foreground flex items-center gap-2 py-2 text-sm">
                  <Loader2 size={14} className="animate-spin" /> Loading…
                </p>
              )}
              {!loading && !rows.length && (
                <p className="text-muted-foreground py-2 text-sm">
                  No routings{sameGarment && target.garment ? ` for ${target.garment}` : ''}. {sameGarment && target.garment ? 'Untick the garment type to see every routing.' : ''}
                </p>
              )}
              {rows.map((r) => {
                const on = r.id === selectedId
                const outside = (r.steps ?? []).filter((s) => s.execution === 'OUTSOURCED').length
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedId(r.id)}
                    aria-pressed={on}
                    className={cn('w-full rounded-lg border px-3 py-2 text-left transition-colors', on ? 'border-primary bg-primary/5 ring-primary ring-1' : 'border-border hover:border-primary/50 hover:bg-secondary/40')}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold" title={r.name}>
                        {r.name}
                      </span>
                      {!r.isActive && <span className="badge-neutral shrink-0">Stopped</span>}
                    </span>
                    <span className="text-muted-foreground block truncate text-[13px]">
                      {r.code} · v{r.version} · {targetOf(r)}
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {(r.steps ?? []).length} steps{outside ? ` · ${outside} outside` : ''}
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

        <div className="min-w-0 space-y-4">
          {!selected ? (
            <Section icon={ListOrdered} title="Its steps">
              <p className="text-muted-foreground text-sm">Pick a routing on the left to see all of it, and what copying it would do.</p>
            </Section>
          ) : (
            <>
              <Section
                icon={CheckCircle2}
                title={`What will be copied into ${target.label ?? 'your routing'}`}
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
                </ul>
              </Section>

              <Section icon={ListOrdered} title={`${selected.name} — ${steps.length} steps`} actions={<span className="text-muted-foreground text-[13px]">{selected.code} · v{selected.version}</span>}>
                <div className="space-y-2">
                  <p className="text-muted-foreground text-[13px]">
                    {targetOf(selected)}
                    {minutes > 0 ? ` · ${minutes.toLocaleString('en-IN', { maximumFractionDigits: 2 })} min a piece` : ''}
                    {selected.isLocked ? ' · locked' : ''}
                  </p>
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="data-table table-compact w-full">
                      <thead>
                        <tr>
                          <th className={cn(th, tight, 'text-center')}>#</th>
                          <th className={cn(th, 'min-w-[9rem]')}>Process</th>
                          <th className={cn(th, tight)}>Done at</th>
                          <th className={th}>Line or unit</th>
                          <th className={th}>Contractor</th>
                          <th className={cn(th, tight, 'text-right')}>Min / pc</th>
                          <th className={cn(th, tight)}>Skipping</th>
                        </tr>
                      </thead>
                      <tbody>
                        {steps.map((s) => (
                          <tr key={s.id ?? s.sequence}>
                            <td className="text-muted-foreground text-center">{s.sequence}</td>
                            <td>
                              <div className="font-medium">{s.operation?.name ?? 'Process'}</div>
                              {s.instructions?.trim() && <div className="text-muted-foreground text-[13px]">{s.instructions}</div>}
                            </td>
                            <td className={cn('whitespace-nowrap', s.execution === 'OUTSOURCED' && 'text-primary font-medium')}>{s.execution === 'OUTSOURCED' ? 'Outside unit' : 'Our floor'}</td>
                            <td>{s.workstation?.name ?? <span className="text-muted-foreground">{s.execution === 'OUTSOURCED' ? 'Picked when sent' : 'Any line'}</span>}</td>
                            <td>{s.contractor?.name ?? <span className="text-muted-foreground">—</span>}</td>
                            <td className="whitespace-nowrap text-right">{s.smv != null && s.smv !== '' ? Number(s.smv) : '—'}</td>
                            <td className="whitespace-nowrap">{s.skip && s.skip !== 'NEVER' ? 'Can be skipped' : 'Never skipped'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {selected.notes && <p className="text-muted-foreground whitespace-pre-line text-[13px]">Notes: {selected.notes}</p>}
                </div>
              </Section>
            </>
          )}
        </div>
      </div>
    </FormFrame>
  )
}
