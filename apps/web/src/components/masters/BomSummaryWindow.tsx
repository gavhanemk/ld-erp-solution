'use client'

import { useEffect, useMemo, useState } from 'react'
import { ClipboardList, Layers, Loader2, Pencil } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

/*
 * A BOM at a glance, over the form it was opened from (29 Dec 2026, the owner: "if user click on bom then on top of the
 * same form he should get one pop up … what material used and how much"). Each material of the colour, a piece and for
 * the pieces typed on the form, size by size where a size takes more or less. The style's other colours on the form and
 * the stages are a click away; "Change BOM" opens the BOM window itself.
 */

/** A colour on the form: its BOM, and the pieces typed for it, size by size. */
export interface BomSummaryColour {
  colour: string | null
  bom: { id: string; version: string }
  /** A BOM of the colour still waiting for approval: Change opens it rather than starting another. */
  draft?: { id: string; version: string } | null
  pieces: number
  sizes: Array<{ sizeId: string; code: string; qty: number }>
}

interface BomLine {
  id: string
  componentItem: { id: string; code: string; name: string; color?: string | null; designNo?: string | null; uom?: { symbol?: string | null; name?: string | null } | null }
  component?: string | null
  department?: { id: string; name: string } | null
  effectiveQty: string | number
  wastagePercent: string | number
  colors?: string[]
  sortOrder?: number
  sizes?: Array<{ sizeId: string; effectiveQty: string | number; size?: { code: string } }>
}

interface BomDetail {
  id: string
  version: string
  status: string
  approvedAt?: string | null
  approvedBy?: { name: string } | null
  baseSize?: { code: string; label?: string | null } | null
  style?: { code: string; name: string } | null
  lines: BomLine[]
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const r3 = (v: number) => Math.round(v * 1000) / 1000
const STATUS: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'Replaced', cls: 'badge-neutral' },
}
const NO_STAGE = '—'

export function BomSummaryWindow({
  colours,
  start = 0,
  onClose,
  onChange,
}: {
  colours: BomSummaryColour[]
  /** The colour clicked. */
  start?: number
  onClose: () => void
  /** Opens the BOM window on this BOM (the draft, when there is one); absent for someone who may not change a BOM. */
  onChange?: (c: BomSummaryColour) => void
}) {
  const [at, setAt] = useState(start)
  const [stage, setStage] = useState('')
  // Colours of one style BOM share it: each BOM is read once.
  const [boms, setBoms] = useState<Record<string, BomDetail>>({})
  const [error, setError] = useState<string | null>(null)
  const c = colours[Math.min(at, colours.length - 1)]
  const bomId = c?.bom.id
  useEffect(() => {
    if (!bomId || boms[bomId]) return
    let alive = true
    setError(null)
    api
      .get<{ data: BomDetail }>(`/masters/bom/${bomId}`)
      .then((r) => alive && setBoms((b) => ({ ...b, [bomId]: r.data })))
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'Could not open the BOM.'))
    return () => {
      alive = false
    }
  }, [bomId, boms])
  const bom = bomId ? boms[bomId] : undefined

  // The colour's materials: the BOM's common lines and those for it, each worked out for the pieces typed.
  const lines = useMemo(() => {
    if (!bom || !c) return []
    const want = (c.colour ?? '').trim().toUpperCase()
    return bom.lines
      .filter((l) => !l.colors?.length || !want || l.colors.some((x) => x.trim().toUpperCase() === want))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((l) => {
        const per = Number(l.effectiveQty)
        const bySize = new Map((l.sizes ?? []).map((s) => [s.sizeId, Number(s.effectiveQty)]))
        // A size of its own takes its own quantity; every other size the line's.
        const sized = c.sizes.filter((s) => s.qty > 0)
        const need = sized.length ? sized.reduce((t, s) => t + (bySize.get(s.sizeId) ?? per) * s.qty, 0) : per * c.pieces
        const differs = sized.filter((s) => bySize.has(s.sizeId) && bySize.get(s.sizeId) !== per).map((s) => `${s.code} ${fmt(bySize.get(s.sizeId)!)}`)
        return { l, per, need: r3(need), differs, unit: l.componentItem.uom?.symbol || l.componentItem.uom?.name || '', stage: l.department?.name ?? NO_STAGE }
      })
  }, [bom, c])
  const stages = useMemo(() => {
    const m = new Map<string, number>()
    for (const x of lines) m.set(x.stage, (m.get(x.stage) ?? 0) + 1)
    return [...m.entries()]
  }, [lines])
  const shown = stage && stages.some(([s]) => s === stage) ? lines.filter((x) => x.stage === stage) : lines
  const st = bom ? (STATUS[bom.status] ?? { label: bom.status, cls: 'badge-neutral' }) : null
  const fact = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</dt>
      <dd className="text-foreground mt-1 break-words font-semibold">{value}</dd>
    </div>
  )
  const chip = (on: boolean) =>
    `rounded-full border px-3 py-1 text-xs font-medium transition-colors ${on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/50 hover:text-foreground'}`
  if (!c) return null

  return (
    <FormFrame
      icon={Layers}
      title="BOM summary"
      subtitle={bom?.style ? `${bom.style.code} — ${bom.style.name}` : 'What each piece is made of, and how much this order needs'}
      width="max-w-4xl"
      sheet
      layer="z-[60]"
      primary={
        onChange ? (
          <button type="button" className="btn-primary" onClick={() => onChange(c)} disabled={!bom} data-bom-change>
            <Pencil size={15} /> {c.draft ? `Open draft v${c.draft.version}` : 'Change BOM'}
          </button>
        ) : null
      }
      primaryInHeader={false}
      primaryInFooter={!!onChange}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
      footerNote={onChange ? (c.draft ? 'A newer BOM is waiting for approval: open it to finish or approve it.' : 'Opens the BOM window over this form; an approved BOM is changed as its next version.') : undefined}
      error={error}
      onClose={onClose}
    >
      {colours.length > 1 && (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Colour">
          {colours.map((x, i) => (
            <button key={`${x.colour}-${i}`} type="button" role="tab" aria-selected={i === at} className={chip(i === at)} onClick={() => setAt(i)}>
              {x.colour || 'No colour'} <span className="opacity-70">· {fmt(x.pieces)} pcs</span>
            </button>
          ))}
        </div>
      )}

      {!bom && !error ? (
        <p className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
          <Loader2 size={16} className="animate-spin" /> Opening the BOM…
        </p>
      ) : bom ? (
        <>
          <Section icon={ClipboardList} title="Summary">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              {fact('Colour', c.colour || 'Every colour')}
              {fact('BOM', <span className={`badge ${st!.cls}`}>{`v${bom.version} · ${st!.label}`}</span>)}
              {fact('Approved', bom.approvedAt ? `${formatDate(bom.approvedAt)}${bom.approvedBy ? ` · ${bom.approvedBy.name}` : ''}` : '—')}
              {fact('Making now', `${fmt(c.pieces)} pcs`)}
            </dl>
          </Section>

          <Section
            icon={Layers}
            title="Materials"
            actions={<span className="text-muted-foreground text-xs">{lines.length === 1 ? '1 material' : `${lines.length} materials`}</span>}
          >
            {stages.length > 1 && (
              <div className="mb-3 flex flex-wrap gap-2" aria-label="Stage">
                <button type="button" className={chip(!stage)} onClick={() => setStage('')}>
                  All stages <span className="opacity-70">· {lines.length}</span>
                </button>
                {stages.map(([s, n]) => (
                  <button key={s} type="button" className={chip(stage === s)} onClick={() => setStage(s)} data-bom-stage={s}>
                    {s === NO_STAGE ? 'No stage' : s} <span className="opacity-70">· {n}</span>
                  </button>
                ))}
              </div>
            )}
            {!lines.length ? (
              <p className="text-muted-foreground text-sm">No material on this BOM for {c.colour || 'this colour'}.</p>
            ) : (
              <>
                <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
                  <table className="sheet-table w-full text-sm tabular-nums" data-bom-summary>
                    <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                      <tr>
                        <th className="px-3 py-2.5 text-left font-semibold">Material</th>
                        <th className="w-36 px-3 py-2.5 text-left font-semibold">Stage</th>
                        <th className="w-36 px-3 py-2.5 text-right font-semibold">A piece</th>
                        <th className="w-40 px-3 py-2.5 text-right font-semibold">For {fmt(c.pieces)} pcs</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map(({ l, per, need, differs, unit }) => {
                        const waste = Number(l.wastagePercent)
                        return (
                          <tr key={l.id} className="border-border border-t">
                            <td className="px-3 py-2.5">
                              <div className="text-foreground font-semibold">
                                {l.componentItem.name}
                                {l.componentItem.color ? <span className="text-muted-foreground font-normal"> · {l.componentItem.color}</span> : null}
                              </div>
                              <div className="text-muted-foreground text-[11px]">
                                <span className="font-mono">{l.componentItem.code}</span>
                                {l.component ? ` · ${l.component}` : ''}
                              </div>
                            </td>
                            <td className="text-muted-foreground px-3 py-2.5">{l.department?.name ?? '—'}</td>
                            <td className="px-3 py-2.5 text-right">
                              {fmt(per)} <span className="text-muted-foreground text-xs">{unit}</span>
                              {waste > 0 && <div className="text-muted-foreground text-[11px]">with {fmt(waste)}% wastage</div>}
                              {differs.length > 0 && (
                                <div className="text-primary text-[11px]" title="Sizes that take their own quantity">
                                  {differs.join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="text-foreground px-3 py-2.5 text-right font-semibold">
                              {fmt(need)} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {/* On a phone: a card a material. */}
                <ul className="space-y-2 sm:hidden">
                  {shown.map(({ l, per, need, differs, unit }) => (
                    <li key={l.id} className="border-border rounded-lg border p-3">
                      <div className="text-foreground font-semibold">
                        {l.componentItem.name}
                        {l.componentItem.color ? <span className="text-muted-foreground font-normal"> · {l.componentItem.color}</span> : null}
                      </div>
                      <div className="text-muted-foreground text-[11px]">
                        <span className="font-mono">{l.componentItem.code}</span>
                        {l.department ? ` · ${l.department.name}` : ''}
                        {l.component ? ` · ${l.component}` : ''}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 text-sm tabular-nums">
                        <span className="text-muted-foreground">
                          {fmt(per)} {unit} a piece
                        </span>
                        <span className="text-foreground font-semibold">
                          {fmt(need)} {unit} for {fmt(c.pieces)} pcs
                        </span>
                      </div>
                      {differs.length > 0 && <div className="text-primary mt-0.5 text-[11px]">{differs.join(' · ')}</div>}
                    </li>
                  ))}
                </ul>
                {c.pieces === 0 && <p className="text-muted-foreground mt-2 text-xs">Type the pieces on the form to see how much this order needs.</p>}
              </>
            )}
          </Section>
        </>
      ) : null}
    </FormFrame>
  )
}
