'use client'

import { useEffect, useState } from 'react'
import { Loader2, Ruler } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Section } from '@/components/purchase/Section'
import { Dot } from '@/components/purchase/VariantChips'
import { itemShade, type ShadeFields } from '@/lib/items'

/**
 * Standard use by colour (colour-wise BOM, 21 Dec 2026): what each colour of
 * an MO should use by its own BOM lines — the common ones and its own — at
 * the quantity a piece, for the pieces planned and the pieces cut so far.
 * Read only, to set beside what the store issued and the floor cut.
 */

interface Material extends ShadeFields {
  itemId: string
  code: string
  name: string
  uom: string | null
  /** How many places its quantities carry (0 for whole pieces). */
  places: number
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
            <div key={c.lineId} className="border-border overflow-x-auto rounded-lg border" data-colour-use={c.colour}>
              <div className="bg-secondary/60 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="text-foreground flex items-center gap-2 font-semibold">
                  <Dot name={c.colour} /> {c.colour}
                  <span className="text-muted-foreground text-xs font-normal">
                    {c.style}
                    {c.bomVersion ? ` · BOM v${c.bomVersion}` : ' · no BOM yet'}
                  </span>
                </span>
                <span className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-xs tabular-nums">
                  <span>
                    {c.planned.toLocaleString('en-IN')} planned · {c.cut.toLocaleString('en-IN')} cut
                  </span>
                  {c.plannedWastagePercent != null && (
                    <span title="This colour's fabric: the BOM's own wastage%, against what cutting has actually wasted so far">
                      Wastage: {pct(c.plannedWastagePercent)} planned
                      {c.actualWastagePercent != null && (
                        <>
                          {' · '}
                          <span className={c.actualWastagePercent > c.plannedWastagePercent + 0.5 ? 'warn-text font-semibold' : ''}>{pct(c.actualWastagePercent)} actual</span>
                        </>
                      )}
                    </span>
                  )}
                </span>
              </div>
              {c.materials.length === 0 ? (
                <p className="text-muted-foreground px-3 py-2 text-xs">No approved BOM on this colour yet, so there is nothing to work out.</p>
              ) : (
                <table className="data-table w-full min-w-[640px]">
                  <thead>
                    <tr>
                      <th>Material</th>
                      <th style={{ textAlign: 'right' }}>A piece</th>
                      <th style={{ textAlign: 'right' }}>For {c.planned.toLocaleString('en-IN')} planned</th>
                      <th style={{ textAlign: 'right' }}>For {c.cut.toLocaleString('en-IN')} cut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.materials.map((m) => (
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
                        <td className="text-right text-xs tabular-nums">{c.cut ? `${amount(m.cut, m.places)} ${m.uom ?? ''}` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}
