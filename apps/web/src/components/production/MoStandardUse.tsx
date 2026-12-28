'use client'

import { useEffect, useMemo, useState } from 'react'
import { Layers, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { Dot } from '@/components/purchase/VariantChips'
import { categoryIcon, itemShade, type ShadeFields } from '@/lib/items'

/**
 * BOM by colour (colour-wise BOM, 21 Dec 2026; redesigned 26 and 28 Dec
 * 2026): what each colour of an MO should use by its own BOM lines — the
 * common ones and its own — at the quantity a piece, for the pieces planned
 * and the pieces cut so far. One tab a colour, one table for the colour
 * picked. Read only, to set beside what the store issued and the floor cut.
 */

interface Material extends ShadeFields {
  itemId: string
  code: string
  name: string
  uom: string | null
  /** How many places its quantities carry (0 for whole pieces). */
  places: number
  /** The group it is shown under — its item category, e.g. "Fabric", "Trims & Accessories". */
  category: string | null
  /** On a line for this colour only: the colour's own material, not a common one. */
  own: boolean
  perPiece: number
  planned: number
  cut: number
}

interface ColourUse {
  lineId: string
  colour: string
  style: string
  bomVersion: string | null
  planned: number
  cut: number
  materials: Material[]
  /** The colour's own fabric line(s), blended by how much each draws. Null: no fabric line on this colour's BOM. */
  plannedWastagePercent: number | null
  /** This colour's own cutting so far, net of opening records. Null: nothing cut yet. */
  actualWastagePercent: number | null
}

const pct = (n: number) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`

/** A quantity in its unit's places: a whole-number unit (pieces) rounded up, as the materials plan asks for it. */
const amount = (n: number, places: number) =>
  places <= 0 ? Math.ceil(n - 1e-9).toLocaleString('en-IN') : n.toLocaleString('en-IN', { maximumFractionDigits: places })
const each = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 4 })

/** Materials under their category, in the order each category is first seen — a BOM's own fabric lines usually come first. */
function groupByCategory(materials: Material[]): Array<{ name: string; materials: Material[] }> {
  const order: string[] = []
  const by = new Map<string, Material[]>()
  for (const m of materials) {
    const key = m.category ?? 'Other'
    if (!by.has(key)) {
      by.set(key, [])
      order.push(key)
    }
    by.get(key)!.push(m)
  }
  return order.map((name) => ({ name, materials: by.get(name)! }))
}

/** The colour's cut and wastage, beside the section's title. */
function Figures({ c }: { c: ColourUse }) {
  const cutPct = c.planned > 0 ? Math.min(100, Math.round((c.cut / c.planned) * 100)) : 0
  const overWastage = c.plannedWastagePercent != null && c.actualWastagePercent != null && c.actualWastagePercent > c.plannedWastagePercent + 0.5
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2" data-colour-figures>
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">Cut</span>
        <span className="text-foreground font-semibold tabular-nums">
          {c.cut.toLocaleString('en-IN')} <span className="text-muted-foreground font-normal">of {c.planned.toLocaleString('en-IN')}</span>
        </span>
        <span className="bg-secondary h-1.5 w-20 overflow-hidden rounded-full" aria-hidden>
          <span className="bg-primary block h-full rounded-full transition-[width]" style={{ width: `${cutPct}%` }} />
        </span>
      </div>
      {c.plannedWastagePercent != null && (
        <div className="flex items-center gap-1.5" title="This colour's fabric: the BOM's wastage, against what cutting has wasted so far">
          <span className="text-muted-foreground text-xs">Wastage</span>
          <span className="badge-neutral">{pct(c.plannedWastagePercent)} planned</span>
          {c.actualWastagePercent != null && <span className={overWastage ? 'badge-warning' : 'badge-success'}>{pct(c.actualWastagePercent)} actual</span>}
        </div>
      )}
    </div>
  )
}

/** A material's group as a small tile, so the groups read at a glance without rows of their own. */
function GroupTile({ name }: { name: string }) {
  const Icon = categoryIcon(name)
  return (
    <span className="bg-primary/10 text-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" title={name} aria-hidden>
      <Icon size={16} />
    </span>
  )
}

/** A material's name, code and what it is, the same on a desk and on a phone. */
function MaterialName({ m, c }: { m: Material; c: ColourUse }) {
  const shade = itemShade(m)
  return (
    <div className="flex min-w-0 items-center gap-3">
      <GroupTile name={m.category ?? 'Other'} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-foreground text-sm font-semibold">{m.code}</span>
          <span className="text-foreground text-sm">{m.name}</span>
          {m.own && <span className="bg-primary/10 text-primary rounded-full px-2 py-0.5 text-[10px] font-semibold">{c.colour} only</span>}
        </div>
        <div className="text-muted-foreground mt-0.5 truncate text-xs">{[m.category, shade].filter(Boolean).join(' · ')}</div>
      </div>
    </div>
  )
}

/** One table for the colour picked: its materials, group by group, a piece, for the pieces planned and cut. */
function ColourTable({ c }: { c: ColourUse }) {
  const rows = useMemo(() => groupByCategory(c.materials).flatMap((g) => g.materials), [c.materials])
  const own = c.materials.filter((m) => m.own).length
  if (c.materials.length === 0) {
    return (
      <p className="border-border text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-sm">
        {c.colour} has no approved BOM yet, so there is nothing to show.
      </p>
    )
  }
  const cutText = (m: Material) => (c.cut ? `${amount(m.cut, m.places)} ${m.uom ?? ''}` : '—')
  return (
    <div className="border-border overflow-hidden rounded-xl border" data-colour-use={c.colour}>
      <div className="hidden md:block">
        <table className="w-full table-fixed text-sm">
          <colgroup>
            <col />
            <col className="w-40" />
            <col className="w-48" />
            <col className="w-48" />
          </colgroup>
          <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
            <tr>
              <th className="px-5 py-3 text-left font-semibold">Material</th>
              <th className="px-5 py-3 text-right font-semibold">A piece</th>
              <th className="px-5 py-3 text-right font-semibold">For {c.planned.toLocaleString('en-IN')} planned</th>
              <th className="px-5 py-3 text-right font-semibold">For {c.cut.toLocaleString('en-IN')} cut</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.itemId} className="border-border hover:bg-secondary/20 border-t">
                <td className="px-5 py-3">
                  <MaterialName m={m} c={c} />
                </td>
                <td className="px-5 py-3 text-right">
                  <span className="bg-primary/10 text-foreground inline-block min-w-[84px] rounded-md px-3 py-1 text-right font-semibold tabular-nums">
                    {each(m.perPiece)} {m.uom}
                  </span>
                </td>
                <td className="text-foreground px-5 py-3 text-right font-medium tabular-nums">
                  {amount(m.planned, m.places)} {m.uom}
                </td>
                <td className={cn('px-5 py-3 text-right font-medium tabular-nums', c.cut ? 'text-foreground' : 'text-muted-foreground')}>{cutText(m)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* On a phone: a card a material, its three figures under it. */}
      <div className="divide-border divide-y md:hidden">
        {rows.map((m) => (
          <div key={m.itemId} className="px-3 py-3">
            <MaterialName m={m} c={c} />
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
              {(
                [
                  ['A piece', `${each(m.perPiece)} ${m.uom ?? ''}`],
                  [`${c.planned.toLocaleString('en-IN')} planned`, `${amount(m.planned, m.places)} ${m.uom ?? ''}`],
                  [`${c.cut.toLocaleString('en-IN')} cut`, cutText(m)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="bg-secondary/50 rounded-md px-1 py-1.5">
                  <div className="text-foreground text-sm font-semibold tabular-nums">{value}</div>
                  <div className="text-muted-foreground text-[11px]">{label}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="border-primary/20 bg-primary/5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t px-5 py-2.5 text-xs">
        <span className="text-foreground">
          <span className="font-semibold">{c.materials.length}</span> {c.materials.length === 1 ? 'material' : 'materials'}
          <span className="text-muted-foreground">{own > 0 ? ` · ${own} for ${c.colour} only, the rest common to every colour` : ' · all common to every colour'}</span>
        </span>
        <span className="text-muted-foreground">
          {c.style}
          {c.bomVersion ? ` · BOM v${c.bomVersion}` : ' · no BOM yet'}
        </span>
      </div>
    </div>
  )
}

export function MoStandardUse({ moId }: { moId: string }) {
  const [rows, setRows] = useState<ColourUse[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setRows(null)
    setError(null)
    api
      .get<{ data: ColourUse[] }>(`/production/orders/${moId}/standard-use`)
      .then((res) => {
        if (!alive) return
        setRows(res.data)
        setPicked((was) => (res.data.some((c) => c.lineId === was) ? was : (res.data[0]?.lineId ?? null)))
      })
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not work out the standard use.'))
    return () => {
      alive = false
    }
  }, [moId])

  const c = rows?.find((r) => r.lineId === picked) ?? rows?.[0] ?? null

  return (
    <Section icon={Layers} title="BOM by colour" actions={c ? <Figures c={c} /> : undefined}>
      {error ? (
        <p className="warn-text text-sm">{error}</p>
      ) : !rows ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={14} className="animate-spin" /> Working it out…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">No colours on this order.</p>
      ) : (
        <div className="space-y-4">
          {/* One tab a colour, side by side; the table below is the colour picked. */}
          <div className="border-border flex flex-wrap gap-x-1 border-b" role="tablist" aria-label="Colours">
            {rows.map((r) => {
              const on = r.lineId === c?.lineId
              return (
                <button
                  key={r.lineId}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setPicked(r.lineId)}
                  className={cn(
                    '-mb-px flex items-center gap-2 rounded-t-lg border-b-2 px-4 py-2.5 text-sm transition-colors',
                    on ? 'border-primary bg-primary/5 text-primary font-semibold' : 'text-muted-foreground hover:text-foreground border-transparent',
                  )}
                  data-colour-tab={r.colour}
                >
                  <Dot name={r.colour} />
                  <span className="capitalize">{r.colour.toLowerCase()}</span>
                  <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums', on ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground')}>
                    {r.planned.toLocaleString('en-IN')}
                  </span>
                </button>
              )
            })}
          </div>
          {c && <ColourTable c={c} />}
        </div>
      )}
    </Section>
  )
}
