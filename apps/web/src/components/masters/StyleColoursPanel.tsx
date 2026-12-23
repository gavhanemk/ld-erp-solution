'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { NO_SWATCH, swatchOf } from '@/lib/swatch'
import { cn, formatRupees } from '@/lib/utils'

interface Material {
  code: string
  name: string
  qty: number
  unit: string | null
}

/** One colour, as /masters/styles/:id/colours sends it (lib/styleSummary styleColourRows on the server). */
interface ColourRow {
  colour: string
  /** `for`: the colours that BOM was made for; none means every colour. */
  bom: { id: string; version: string; status: string; for: string[] } | null
  fabric: Material[]
  fabricCommon: boolean
  others: Material[]
  cost?: number | null
  price?: number | null
  item: { id: string; code: string } | null
  skus: number
  barcodes: number
}

interface Data {
  style: { id: string; code: string }
  sizes: number
  seesCosts: boolean
  rows: ColourRow[]
}

type Show = 'all' | 'noBom' | 'noItem' | 'noBarcodes'

/** Above this many colours the table gets a search and quick filters, and scrolls inside a box of its own. */
const MANY = 8
/** Materials named in a cell before "+N more". */
const NAMED = 2

const amount = (m: Material) => `${m.qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })}${m.unit ? ` ${m.unit}` : ''}`
const rupee = (n: number) => (Number.isInteger(n) ? `₹${n.toLocaleString('en-IN')}` : formatRupees(n))
const key = (s: string) => s.trim().toLowerCase()

function Materials({ list, note }: { list: Material[]; note?: string }) {
  const named = list.slice(0, NAMED)
  const rest = list.slice(NAMED)
  return (
    <div className="space-y-0.5">
      {named.map((m, i) => (
        <div key={`${m.code}-${i}`} className="whitespace-nowrap" title={m.name}>
          <span className="font-mono">{m.code}</span>
          <span className="text-muted-foreground"> · {amount(m)}</span>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="text-muted-foreground" title={rest.map((m) => `${m.code} · ${amount(m)}`).join('\n')}>
          +{rest.length} more
        </div>
      )}
      {note && <div className="text-muted-foreground">{note}</div>}
    </div>
  )
}

/**
 * A style's colours, opened under its row on the Styles list (23 Dec 2026, the owner: a style can have more than
 * fifty colours, so they need a table of their own). One row a colour: what the style's BOM gives it — its own
 * fabric and other colour materials, its cost and price — then its finished item, its SKUs (one a size) and how many
 * carry a barcode. With many colours it can be searched and narrowed to the ones that still need something.
 */
export function StyleColoursPanel({ styleId }: { styleId: string }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [show, setShow] = useState<Show>('all')

  useEffect(() => {
    let alive = true
    api
      .get<{ data: Data }>(`/masters/styles/${styleId}/colours`)
      .then((res) => {
        if (alive) setData(res.data)
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not load the colours.')
      })
    return () => {
      alive = false
    }
  }, [styleId])

  const counts = useMemo(
    () => ({
      noBom: data?.rows.filter((r) => !r.bom).length ?? 0,
      noItem: data?.rows.filter((r) => !r.item).length ?? 0,
      noBarcodes: data?.rows.filter((r) => r.item && r.barcodes < r.skus).length ?? 0,
    }),
    [data],
  )

  const shown = useMemo(() => {
    const words = key(find)
    return (data?.rows ?? []).filter((r) => {
      if (words && !key(r.colour).includes(words)) return false
      if (show === 'noBom') return !r.bom
      if (show === 'noItem') return !r.item
      if (show === 'noBarcodes') return !!r.item && r.barcodes < r.skus
      return true
    })
  }, [data, find, show])

  if (error) return <p className="px-3 py-2 text-xs text-red-400">{error}</p>
  if (!data)
    return (
      <p className="text-muted-foreground px-3 py-2 text-xs">
        <Loader2 size={12} className="mr-1.5 inline animate-spin" /> Loading colours…
      </p>
    )

  const many = data.rows.length > MANY
  // Which BOM a colour is on matters only when the style has more than one in use (older ones made a colour each).
  const bomColumn = new Set(data.rows.map((r) => r.bom?.id).filter(Boolean)).size > 1
  const filters: Array<{ value: Show; label: string; count: number }> = [
    { value: 'all', label: 'All', count: data.rows.length },
    { value: 'noBom', label: 'Not on the BOM', count: counts.noBom },
    { value: 'noItem', label: 'No item yet', count: counts.noItem },
    { value: 'noBarcodes', label: 'Barcodes missing', count: counts.noBarcodes },
  ]
  const span = 6 + (bomColumn ? 1 : 0) + (data.seesCosts ? 2 : 0)

  return (
    <div className="border-border bg-card mt-0.5 overflow-hidden rounded-lg border" role="region" aria-label={`Colours of ${data.style.code}`}>
      {many && (
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <label className="relative">
            <span className="sr-only">Find a colour</span>
            <Search size={13} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
            <input
              type="search"
              className="form-input !h-8 w-52 !pl-8 !text-xs"
              placeholder="Find a colour"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
          {filters.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setShow(f.value)}
              disabled={f.value !== 'all' && f.count === 0}
              aria-pressed={show === f.value}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs disabled:opacity-40',
                show === f.value ? 'border-primary/40 bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {f.label} <span className="tabular-nums">{f.count}</span>
            </button>
          ))}
          <span className="text-muted-foreground ml-auto text-xs">
            Showing {shown.length} of {data.rows.length}
          </span>
        </div>
      )}
      <div className={cn(many && 'max-h-[24rem] overflow-y-auto')}>
        <table className="subtable w-full">
          <thead className="sticky top-0 z-10">
            <tr>
              <th>Colour</th>
              {bomColumn && <th>BOM</th>}
              <th>Its fabric</th>
              <th>Its other materials</th>
              {data.seesCosts && <th className="text-right">Cost / pc</th>}
              {data.seesCosts && <th className="text-right">Price</th>}
              <th>Finished item</th>
              <th className="text-right">SKUs</th>
              <th>Barcodes</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={span} className="text-muted-foreground py-3 text-center">
                  No colour matches.
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.colour}>
                <td>
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium">
                    <span className="border-border h-3 w-3 shrink-0 rounded-full border" style={{ background: swatchOf(r.colour) ?? NO_SWATCH }} aria-hidden />
                    {r.colour}
                  </span>
                </td>
                {bomColumn && (
                  <td className="whitespace-nowrap">
                    {r.bom ? (
                      <div>
                        <span className={r.bom.status === 'APPROVED' ? 'badge-success' : 'badge-warning'}>
                          v{r.bom.version} {r.bom.status === 'APPROVED' ? 'Approved' : 'Draft'}
                        </span>
                        {/* Two BOMs can both be v1.0: which colours each was made for tells them apart. */}
                        <div className="text-muted-foreground mt-0.5" title={r.bom.for.join(', ') || undefined}>
                          {r.bom.for.length === 0
                            ? 'Made for every colour'
                            : r.bom.for.length <= 2
                              ? `Made for ${r.bom.for.join(' and ')}`
                              : `Made for ${r.bom.for.length} colours`}
                        </div>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                )}
                {r.bom ? (
                  <>
                    <td>
                      {r.fabric.length ? (
                        <Materials list={r.fabric} note={r.fabricCommon ? 'Same for every colour' : undefined} />
                      ) : (
                        <span className="text-amber-600">No fabric on the BOM</span>
                      )}
                    </td>
                    <td>{r.others.length ? <Materials list={r.others} /> : <span className="text-muted-foreground">—</span>}</td>
                  </>
                ) : (
                  <td colSpan={2} className="text-amber-600">
                    Not on the BOM yet
                  </td>
                )}
                {data.seesCosts && (
                  <td className="whitespace-nowrap text-right tabular-nums">
                    {r.cost != null ? rupee(r.cost) : <span className="text-muted-foreground">{r.bom ? 'not costed' : '—'}</span>}
                  </td>
                )}
                {data.seesCosts && (
                  <td className="whitespace-nowrap text-right tabular-nums">
                    {r.price != null ? rupee(r.price) : <span className="text-muted-foreground">{r.bom ? 'not priced' : '—'}</span>}
                  </td>
                )}
                <td className="whitespace-nowrap">
                  {r.item ? <span className="font-mono">{r.item.code}</span> : <span className="text-amber-600">No item yet</span>}
                </td>
                <td className="text-right tabular-nums">{r.item ? r.skus : <span className="text-muted-foreground">—</span>}</td>
                <td className="whitespace-nowrap">
                  {r.item ? (
                    <span className={r.barcodes < r.skus ? 'text-amber-600' : 'text-muted-foreground'}>
                      {r.barcodes} of {r.skus}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
