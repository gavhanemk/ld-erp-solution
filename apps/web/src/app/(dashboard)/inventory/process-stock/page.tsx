'use client'

import { Fragment, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, ChevronDown, ChevronRight, Download, Factory, Layers, RefreshCw, Search, X } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { downloadRows, type ExportColumn } from '@/lib/export'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { loadInHouseBrands, type OwnBrand } from '@/components/sales/brand'

/*
 * Inventory → Process Stock (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §5):
 * where every order's pieces are on the production floor now — a row per
 * order line (style · colour), a column per stage holding pieces, then what
 * is packed. Read-only, from the Production Floor's own entries: pieces move
 * only there, on transfer cards. A row opens its sizes and a link to its job
 * card on the floor.
 */

interface Stage {
  key: string
  name: string
  pieces: number
}
interface Pieces {
  byStage: Record<string, number>
  packed: number
}
interface Row extends Pieces {
  /** The order line the row is: one order can have two lines of one style and colour. */
  moLineId: string
  moId: string
  moNumber: string
  openingRef: string | null
  soNumber: string | null
  opening: boolean
  style: string
  colour: string
  jobCardId: string | null
  stepId: string
  total: number
  sizes: Array<Pieces & { size: string }>
}
interface Data {
  stages: Stage[]
  packed: number
  rows: Row[]
}

/** A figure, blank for nought. */
const num = (n: number | undefined) => (n ? n.toLocaleString('en-IN') : '')
const rowKey = (r: Row) => r.moLineId
/** The order's job card on the Production Floor, at the furthest stage holding its pieces. */
const floorLink = (r: Row) => `/production/floor?tab=stages&card=${encodeURIComponent(r.jobCardId ?? '')}&step=${encodeURIComponent(r.stepId)}`

export default function ProcessStockPage() {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [stageId, setStageId] = useState('')
  const [brandId, setBrandId] = useState('')
  const [withPieces, setWithPieces] = useState(true)
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => {
    loadInHouseBrands()
      .then(setBrands)
      .catch(() => {
        // The page works without the brand list.
      })
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (term) qs.set('q', term)
      if (stageId) qs.set('stageId', stageId)
      if (brandId) qs.set('brandId', brandId)
      if (withPieces) qs.set('withPieces', '1')
      const res = await api.get<{ data: Data }>(`/inventory/process-stock?${qs}`)
      setData(res.data)
      setError(null)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load process stock. Is the API running?'))
    } finally {
      setLoading(false)
    }
  }, [term, stageId, brandId, withPieces])
  useEffect(() => {
    void load()
  }, [load])

  const rows = data?.rows ?? []
  // The summary: every stage holding pieces. The table: a column only for a stage its rows hold pieces at, in route order.
  const holding = (data?.stages ?? []).filter((s) => s.pieces > 0)
  const columns = holding.filter((s) => rows.some((r) => (r.byStage[s.key] ?? 0) !== 0))
  // To Excel (G24, 24 Dec 2026): what is shown, each order line then its sizes.
  const [exporting, setExporting] = useState(false)
  const toExcel = async () => {
    setExporting(true)
    try {
      type Line = { order: string; so: string; style: string; colour: string; size: string; byStage: Record<string, number>; packed: number; total: number }
      const lines: Line[] = rows.flatMap((r) => [
        { order: `${r.moNumber}${r.openingRef ? ` · ${r.openingRef}` : ''}`, so: r.soNumber ?? '', style: r.style, colour: r.colour, size: 'All', byStage: r.byStage, packed: r.packed, total: r.total },
        ...r.sizes.map((z) => ({ order: r.moNumber, so: r.soNumber ?? '', style: r.style, colour: r.colour, size: z.size, byStage: z.byStage, packed: z.packed, total: Object.values(z.byStage).reduce((t, n) => t + n, 0) + z.packed })),
      ])
      const cols: ExportColumn<Line>[] = [
        { header: 'Order', value: (l) => l.order },
        { header: 'Sales order', value: (l) => l.so },
        { header: 'Style', value: (l) => l.style },
        { header: 'Colour', value: (l) => l.colour },
        { header: 'Size', value: (l) => l.size },
        ...columns.map((c) => ({ header: c.name, value: (l: Line) => l.byStage[c.key] ?? 0 })),
        { header: 'Packed', value: (l) => l.packed },
        { header: 'Total', value: (l) => l.total },
      ]
      await downloadRows({ rows: lines, columns: cols, name: 'process-stock', sheet: 'Process Stock', format: 'xlsx' })
    } finally {
      setExporting(false)
    }
  }
  const narrowed = term !== '' || stageId !== '' || brandId !== ''
  const span = columns.length + 5
  const chip = 'flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-sm'
  const pill = (active: boolean) => `${chip} transition-colors ${active ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`

  return (
    <div className="space-y-5">
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Process Stock</h1>
          <p className="page-subtitle">Where every order&apos;s pieces are on the production floor now</p>
          <p className="text-muted-foreground mt-1 text-xs">
            Nothing is moved here: pieces move only on the Production Floor, with transfer cards. Click an order to see its sizes and open its work card.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-secondary h-9 px-3 text-sm" onClick={() => void toExcel()} disabled={loading || exporting || !rows.length} title="The rows shown, with each order's sizes, to Excel">
            <Download size={15} /> Excel
          </button>
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}

      {/* Pieces at each stage, then packed: a stage picks itself as the filter. */}
      {data && (holding.length > 0 || data.packed > 0) && (
        <div className="flex flex-wrap items-center gap-2" aria-label="Pieces by stage">
          {holding.map((s) => (
            <button
              key={s.key}
              type="button"
              className={pill(stageId === s.key)}
              onClick={() => setStageId(stageId === s.key ? '' : s.key)}
              title={stageId === s.key ? 'Show every stage' : `Show only orders with pieces at ${s.name}`}
            >
              {s.name} <span className="text-foreground font-semibold tabular-nums">{s.pieces.toLocaleString('en-IN')}</span>
            </button>
          ))}
          <span className={`${chip} border-border text-muted-foreground`}>
            Packed <span className="text-foreground font-semibold tabular-nums">{data.packed.toLocaleString('en-IN')}</span>
          </span>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <div className="bg-field border-field-edge flex w-full items-center gap-2 rounded-lg border px-3 py-1.5 sm:w-72">
            <Search size={14} className="text-muted-foreground shrink-0" />
            <input
              className="text-foreground placeholder:text-muted-foreground w-full border-0 bg-transparent text-sm outline-none"
              placeholder="Order, style, colour, old ref…"
              title="Search by production order, sales order, old order reference, style or colour"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search process stock"
              data-hotkey="search"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} className="text-muted-foreground hover:text-foreground" aria-label="Clear search">
                <X size={14} />
              </button>
            )}
          </div>
          <SmartSelect
            className="border-border bg-secondary text-foreground h-8 cursor-pointer rounded-lg border px-2 text-xs outline-none"
            value={stageId}
            onChange={(e) => setStageId(e.target.value)}
            aria-label="Stage"
          >
            <option value="">Every stage</option>
            {(data?.stages ?? []).map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </SmartSelect>
          <SmartSelect
            className="border-border bg-secondary text-foreground h-8 cursor-pointer rounded-lg border px-2 text-xs outline-none"
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
            aria-label="Brand"
          >
            <option value="">Every brand</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </SmartSelect>
          <label className="text-muted-foreground flex items-center gap-2 text-xs" title="Leave out orders with no pieces on the floor now">
            <input type="checkbox" checked={withPieces} onChange={(e) => setWithPieces(e.target.checked)} /> Only with pieces
          </label>
          {(narrowed || !withPieces) && (
            <button
              type="button"
              className="text-primary whitespace-nowrap text-xs hover:underline"
              onClick={() => {
                setSearch('')
                setStageId('')
                setBrandId('')
                setWithPieces(true)
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {!data ? (
          // Not loaded yet, or the load failed (said above): no "nothing here" note before anything is known.
          loading ? (
            <div className="space-y-2 p-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton h-12 w-full rounded-lg" />
              ))}
            </div>
          ) : null
        ) : !rows.length ? (
          <div className="px-4 py-12 text-center">
            <Layers size={28} className="text-muted-foreground mx-auto" />
            <p className="text-foreground mt-2 text-sm font-medium">
              {narrowed ? 'Nothing matches these filters.' : withPieces ? 'No pieces on the production floor now.' : 'No production order is on the floor now.'}
            </p>
            <p className="text-muted-foreground mx-auto mt-1 max-w-lg text-sm">
              {narrowed
                ? 'Try another search, stage or brand, or clear the filters.'
                : 'Pieces show here once an order is cut, or opening pieces are entered at a process, and stay until they are packed.'}
            </p>
          </div>
        ) : (
          // On a phone the table scrolls sideways in this box; the page does not.
          <div className="overflow-x-auto">
            <table className="data-table table-compact w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>Order</th>
                  <th>Style · Colour</th>
                  {columns.map((s) => (
                    <th key={s.key} className="whitespace-nowrap text-right">
                      {s.name}
                    </th>
                  ))}
                  <th className="text-right">Packed</th>
                  <th className="text-right">Total</th>
                  <th aria-label="Sizes" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const k = rowKey(r)
                  const shown = open === k
                  return (
                    <Fragment key={k}>
                      <tr className="cursor-pointer" onClick={() => setOpen(shown ? null : k)} aria-expanded={shown}>
                        {/* On a phone the order and style wrap, so the stage figures stay in view. */}
                        <td className="text-xs sm:whitespace-nowrap">
                          <span className="text-primary whitespace-nowrap font-mono">{r.moNumber}</span>
                          {r.openingRef && <span className="text-foreground whitespace-nowrap"> · {r.openingRef}</span>}
                          {r.opening && <span className="badge-neutral ml-1.5">opening</span>}
                          {r.soNumber && <span className="text-muted-foreground block whitespace-nowrap text-[11px]">Sales order {r.soNumber}</span>}
                        </td>
                        <td className="text-xs sm:whitespace-nowrap">
                          <span className="whitespace-nowrap">{r.style}</span> <span className="text-muted-foreground whitespace-nowrap">· {r.colour}</span>
                        </td>
                        {columns.map((s) => (
                          <td key={s.key} className="text-right tabular-nums">
                            {num(r.byStage[s.key])}
                          </td>
                        ))}
                        <td className="text-right tabular-nums">{num(r.packed)}</td>
                        <td className="text-right font-semibold tabular-nums">{num(r.total)}</td>
                        <td className="w-8">
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                            onClick={(e) => {
                              e.stopPropagation()
                              setOpen(shown ? null : k)
                            }}
                            aria-label={shown ? `Hide the sizes of ${r.moNumber}` : `Show the sizes of ${r.moNumber}`}
                          >
                            {shown ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          </button>
                        </td>
                      </tr>
                      {shown && (
                        <>
                          {r.sizes.map((z) => (
                            <tr key={`${k}|${z.size}`} className="bg-secondary/40">
                              <td colSpan={2} className="text-muted-foreground pl-6 text-xs">
                                Size <span className="text-foreground font-semibold">{z.size}</span>
                              </td>
                              {columns.map((s) => (
                                <td key={s.key} className="text-right text-xs tabular-nums">
                                  {num(z.byStage[s.key])}
                                </td>
                              ))}
                              <td className="text-right text-xs tabular-nums">{num(z.packed)}</td>
                              <td className="text-right text-xs font-semibold tabular-nums">
                                {num(Object.values(z.byStage).reduce((n, v) => n + v, 0) + z.packed)}
                              </td>
                              <td />
                            </tr>
                          ))}
                          <tr className="bg-secondary/40">
                            <td colSpan={span} className="pl-6 text-xs">
                              {r.jobCardId ? (
                                <Link href={floorLink(r)} className="text-primary inline-flex items-center gap-1.5 font-medium hover:underline">
                                  <Factory size={14} /> Open on Production Floor
                                </Link>
                              ) : (
                                <span className="text-muted-foreground">This order has no work card yet.</span>
                              )}
                              <span className="text-muted-foreground"> · its work card, where the pieces are counted in and sent on</span>
                            </td>
                          </tr>
                        </>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="border-border text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-4 py-2.5 text-[11px]">
          <span>
            Pieces at a stage: on the way there, in hand, done, in rework, found short on arrival, waiting for a decision, or set aside as B-grade. Packed: gone to finished goods. Pieces written off are not counted.
          </span>
          <span className="ml-auto whitespace-nowrap tabular-nums">
            {rows.length} {rows.length === 1 ? 'order line' : 'order lines'}
          </span>
        </div>
      </div>
    </div>
  )
}
