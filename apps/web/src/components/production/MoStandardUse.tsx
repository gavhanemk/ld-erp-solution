'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, Ruler } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { Dot } from '@/components/purchase/VariantChips'
import { categoryIcon, itemShade, type ShadeFields } from '@/lib/items'

/**
 * Standard use by colour (colour-wise BOM, 21 Dec 2026; redesigned 26 Dec
 * 2026): what each colour of an MO should use by its own BOM lines — the
 * common ones and its own — at the quantity a piece, for the pieces planned
 * and the pieces cut so far. Read only, to set beside what the store issued
 * and the floor cut.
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

function ColourCard({ c }: { c: ColourUse }) {
  const groups = useMemo(() => groupByCategory(c.materials), [c.materials])
  const cutPct = c.planned > 0 ? Math.min(100, Math.round((c.cut / c.planned) * 100)) : 0
  const overWastage = c.plannedWastagePercent != null && c.actualWastagePercent != null && c.actualWastagePercent > c.plannedWastagePercent + 0.5

  return (
    <div className="border-border overflow-hidden rounded-xl border" data-colour-use={c.colour}>
      <div className="bg-secondary/40 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Dot name={c.colour} />
          <div>
            <p className="text-foreground text-sm font-semibold leading-tight">{c.colour}</p>
            <p className="text-muted-foreground text-xs">
              {c.style}
              {c.bomVersion ? ` · BOM v${c.bomVersion}` : ' · no BOM yet'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <div className="min-w-[150px]">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="text-muted-foreground">Cut</span>
              <span className="text-foreground font-medium tabular-nums">
                {c.cut.toLocaleString('en-IN')} <span className="text-muted-foreground font-normal">of {c.planned.toLocaleString('en-IN')}</span>
              </span>
            </div>
            <div className="bg-secondary mt-1.5 h-1.5 w-36 overflow-hidden rounded-full">
              <div className="bg-primary h-full rounded-full transition-[width]" style={{ width: `${cutPct}%` }} />
            </div>
          </div>

          {c.plannedWastagePercent != null && (
            <div
              className="flex items-center gap-1.5"
              title="This colour's fabric: the BOM's own wastage%, against what cutting has actually wasted so far"
            >
              <span className="text-muted-foreground text-xs">Wastage</span>
              <span className="badge-neutral">{pct(c.plannedWastagePercent)} planned</span>
              {c.actualWastagePercent != null && (
                <span className={overWastage ? 'badge-warning' : 'badge-success'}>{pct(c.actualWastagePercent)} actual</span>
              )}
            </div>
          )}
        </div>
      </div>

      {c.materials.length === 0 ? (
        <p className="text-muted-foreground px-4 py-3 text-xs">No approved BOM on this colour yet, so there is nothing to work out.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table w-full min-w-[640px]">
            <thead>
              <tr>
                <th>Material</th>
                <th style={{ textAlign: 'right' }}>A piece</th>
                <th style={{ textAlign: 'right' }}>For {c.planned.toLocaleString('en-IN')} planned</th>
                <th style={{ textAlign: 'right' }}>For {c.cut.toLocaleString('en-IN')} cut</th>
              </tr>
            </thead>
            {groups.map((g) => {
              const Icon = categoryIcon(g.name)
              return (
                <tbody key={g.name} className="border-border border-t-2">
                  <tr className="bg-secondary/30">
                    <td colSpan={4} className="px-3 py-1.5">
                      <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
                        <Icon size={12} aria-hidden /> {g.name}
                        <span className="font-normal normal-case">· {g.materials.length}</span>
                      </span>
                    </td>
                  </tr>
                  {g.materials.map((m) => (
                    <tr key={m.itemId}>
                      <td>
                        <span className="font-mono text-xs">{m.code}</span> <span className="text-xs">{m.name}</span>
                        {m.own && (
                          <span className="bg-primary/10 text-primary ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold">{c.colour}&apos;s own</span>
                        )}
                        {itemShade(m) && <span className="text-muted-foreground block text-[11px]">{itemShade(m)}</span>}
                      </td>
                      <td className="text-right text-xs tabular-nums">
                        {each(m.perPiece)} {m.uom}
                      </td>
                      <td className="text-right text-xs tabular-nums">
                        {amount(m.planned, m.places)} {m.uom}
                      </td>
                      <td className={cn('text-right text-xs tabular-nums', !c.cut && 'text-muted-foreground')}>
                        {c.cut ? `${amount(m.cut, m.places)} ${m.uom ?? ''}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              )
            })}
          </table>
        </div>
      )}
    </div>
  )
}

export function MoStandardUse({ moId }: { moId: string }) {
  const [rows, setRows] = useState<ColourUse[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setRows(null)
    setError(null)
    api
      .get<{ data: ColourUse[] }>(`/production/orders/${moId}/standard-use`)
      .then((res) => alive && setRows(res.data))
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not work out the standard use.'))
    return () => {
      alive = false
    }
  }, [moId])

  return (
    <Section icon={Ruler} title="Standard use by colour">
      <p className="text-muted-foreground mb-3 text-xs">
        What each colour&apos;s BOM says it uses: its quantity a piece, for the pieces planned and for the pieces cut so far, size by size where the BOM gives
        a size its own quantity. A colour&apos;s own material is marked; the rest is common to every colour.
      </p>
      {error ? (
        <p className="warn-text text-sm">{error}</p>
      ) : !rows ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={14} className="animate-spin" /> Working it out…
        </p>
      ) : (
        <div className="space-y-4">
          {rows.map((c) => (
            <ColourCard key={c.lineId} c={c} />
          ))}
        </div>
      )}
    </Section>
  )
}
