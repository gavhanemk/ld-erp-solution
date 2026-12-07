'use client'

import { useEffect, useMemo, useState } from 'react'
import { Grid3x3, Loader2, Plus } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'

interface Parameter {
  id: string
  name: string
  values?: Array<{ id: string; name: string; sortOrder?: number }>
}
interface Variant {
  id: string
  code: string
  isActive: boolean
  values: Record<string, { id: string; name: string }>
}
interface VariantsData {
  parent: { id: string; code: string; name: string; unit: string | null }
  parameters: Parameter[]
  variants: Variant[]
}

/** What the window hands back: one quantity per variant picked, and the rate for all of them (may be empty). */
export interface VariantPicks {
  picks: Array<{ itemId: string; qty: string }>
  rate: string
}

/**
 * An item with colours and sizes, bought parameter by parameter (7 Dec 2026):
 * its colour × size grid as the Item Master made it, a quantity in each
 * combination wanted, and one rate for them all. Each combination given a
 * quantity becomes its own order line, on its own variant, where the quantity
 * and rate can still be changed. Only the combinations made in the master are
 * offered; switched-off ones are left out.
 */
export function VariantPickDialog({
  parentId,
  existing,
  unitOf,
  rateLabel = 'Rate for all the lines (optional)',
  onClose,
  onAdd,
}: {
  parentId: string
  /** Quantities already on the order for its variants, to start from. */
  existing: Record<string, string>
  /** The unit a variant's quantity is entered in (its usual buying unit). */
  unitOf: (itemId: string) => string
  /** What the one rate box is called: an enquiry asks an expected rate. */
  rateLabel?: string
  onClose: () => void
  onAdd: (p: VariantPicks) => void
}) {
  const [data, setData] = useState<VariantsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [qty, setQty] = useState<Record<string, string>>(existing)
  const [rate, setRate] = useState('')

  useEffect(() => {
    let alive = true
    api
      .get<{ data: VariantsData }>(`/masters/items/${parentId}/variants`)
      .then((r) => alive && setData(r.data))
      .catch((err) => alive && setError(apiErrorMessage(err, 'Its colours and sizes could not be loaded.')))
    return () => {
      alive = false
    }
  }, [parentId])

  const live = useMemo(() => (data?.variants ?? []).filter((v) => v.isActive), [data])

  // The parameters its variants actually use, in the category's order (Colour, then Size).
  const used = useMemo(() => (data?.parameters ?? []).filter((p) => live.some((v) => v.values[p.id])), [data, live])

  /** The values one parameter takes across the variants, in the master's order. */
  const valuesOf = (p: Parameter) => {
    const order = new Map((p.values ?? []).map((v, i) => [v.id, v.sortOrder ?? i]))
    const seen = new Map<string, string>()
    for (const v of live) {
      const val = v.values[p.id]
      if (val && !seen.has(val.id)) seen.set(val.id, val.name)
    }
    return [...seen.entries()].sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0) || a[1].localeCompare(b[1]))
  }

  const picked = live.filter((v) => Number(qty[v.id]) > 0)
  const unit = live[0] ? unitOf(live[0].id) : (data?.parent.unit ?? '')

  const box = (v: Variant) => (
    <StepInput
      decimals
      className="form-input h-9 w-full text-right"
      placeholder="—"
      value={qty[v.id] ?? ''}
      onValueChange={(val) => setQty((q) => ({ ...q, [v.id]: val }))}
      aria-label={`Quantity of ${v.code}`}
    />
  )

  // Two parameters: a grid, the first down the side, the second across. Otherwise a list.
  const grid = used.length === 2
  const [rowsP, colsP] = used
  const rowVals = grid ? valuesOf(rowsP) : []
  const colVals = grid ? valuesOf(colsP) : []
  const cellOf = (r: string, c: string) => live.find((v) => v.values[rowsP.id]?.id === r && v.values[colsP.id]?.id === c)
  const labelOf = (v: Variant) => used.map((p) => v.values[p.id]?.name).filter(Boolean).join(' · ') || v.code

  const primary = (
    <button type="button" className="btn-primary" disabled={!picked.length} onClick={() => onAdd({ picks: picked.map((v) => ({ itemId: v.id, qty: qty[v.id] })), rate })}>
      <Plus size={15} /> {picked.length ? `Add ${picked.length} ${picked.length === 1 ? 'line' : 'lines'}` : 'Add'}
    </button>
  )

  return (
    <FormFrame
      icon={Grid3x3}
      title={data ? `${data.parent.name} — colours & sizes` : 'Colours & sizes'}
      subtitle={data ? `${data.parent.code} · type a quantity in each combination you want; leave the rest empty` : undefined}
      primary={primary}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      footerNote={picked.length ? `${picked.length} ${picked.length === 1 ? 'combination' : 'combinations'} · each becomes its own line, where qty and rate can still be changed` : 'Nothing picked yet'}
      error={error}
      onClose={onClose}
      width="max-w-4xl"
      layer="z-[60]"
    >
      {!data ? (
        !error && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={15} className="animate-spin" /> Loading its colours and sizes…
          </p>
        )
      ) : live.length === 0 ? (
        <p className="text-muted-foreground text-sm">This item has no colours or sizes in use. Add them in Masters → Items.</p>
      ) : (
        <div className="po-form space-y-3">
          <Section icon={Grid3x3} title="Rate">
            <label className="block max-w-xs">
              <span className="form-label">{rateLabel}</span>
              <StepInput decimals className="form-input h-10 text-right" placeholder="0.00" value={rate} onValueChange={setRate} aria-label="Rate for all lines" />
              <span className="text-muted-foreground mt-1 block text-xs">Each line's rate can still be changed after it is added.</span>
            </label>
          </Section>
          <Section icon={Grid3x3} title={`Quantity${unit ? ` (${unit})` : ''}`}>
            {grid ? (
              <div className="overflow-x-auto">
                <table className="line-table w-full text-sm">
                  <thead>
                    <tr>
                      <th className="text-left">
                        {rowsP.name} \ {colsP.name}
                      </th>
                      {colVals.map(([id, name]) => (
                        <th key={id} className="min-w-[6rem] text-right">
                          {name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rowVals.map(([rid, rname]) => (
                      <tr key={rid}>
                        <td className="text-foreground px-3 py-1.5 font-medium">{rname}</td>
                        {colVals.map(([cid]) => {
                          const v = cellOf(rid, cid)
                          return (
                            <td key={cid} className="px-2 py-1.5">
                              {v ? box(v) : <span className="text-muted-foreground block text-center text-xs">not made</span>}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <table className="line-table w-full text-sm">
                <thead>
                  <tr>
                    <th className="text-left">{used.map((p) => p.name).join(' · ') || 'Variant'}</th>
                    <th className="text-left">Code</th>
                    <th className="w-40 text-right">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {live.map((v) => (
                    <tr key={v.id}>
                      <td className="text-foreground px-3 py-1.5 font-medium">{labelOf(v)}</td>
                      <td className="text-muted-foreground px-3 py-1.5 font-mono text-xs">{v.code}</td>
                      <td className="px-2 py-1.5">{box(v)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      )}
    </FormFrame>
  )
}
