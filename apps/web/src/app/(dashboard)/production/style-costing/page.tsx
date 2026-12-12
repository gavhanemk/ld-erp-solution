'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowDownRight, ArrowUpRight, Calculator, History, Layers, RefreshCw, Shirt, Tag } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'

/** A style to pick, as GET /production/style-costing/styles gives it. */
interface StyleChoice {
  id: string
  code: string
  name: string
  colours: string[]
  brand: string | null
  boms: number
}

interface Figures {
  material: number
  labour: number
  overhead: number
  cost: number
  price: number | null
  margin: number | null
}

interface ColourCosting {
  colour: string | null
  bom: (Figures & { id: string; version: string; forAllColours: boolean; components: number; baseSize: string | null; approvedAt: string | null; approvedBy: string | null }) | null
  draft: { id: string; version: string } | null
}

interface VersionRow extends Figures {
  id: string
  version: string
  colours: string[]
  status: 'DRAFT' | 'APPROVED' | 'OBSOLETE'
  createdAt: string
  approvedAt: string | null
  approvedBy: string | null
  copiedFrom: string | null
  previousVersion: string | null
  costChange: number | null
}

interface Costing {
  style: { id: string; code: string; name: string; garment: string | null; brand: string | null; sizeRun: string | null; colours: string[] }
  colours: ColourCosting[]
  versions: VersionRow[]
}

const STATUS: Record<VersionRow['status'], { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}

const money = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const pct = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`)

/**
 * Production → Style Costing (12 Dec 2026, the owner): one style's costing in
 * one place. Step 1: the BOM approved for each colour now — material, labour,
 * overhead, cost and price per piece — and every version's figures, with
 * what each changed the cost by. Its MOs, customers and actual cost follow.
 */
export default function StyleCostingPage() {
  const allowed = can('production.style-costing', 'view') && can('masters.costing', 'view')
  const [styles, setStyles] = useState<StyleChoice[]>([])
  const [styleId, setStyleId] = useState('')
  const [colour, setColour] = useState('')
  const [data, setData] = useState<Costing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!allowed) return
    api
      .get<{ data: StyleChoice[] }>('/production/style-costing/styles')
      .then((r) => {
        setStyles(r.data)
        // Opened from a link with ?style=: that style.
        const asked = new URLSearchParams(window.location.search).get('style')
        if (asked && r.data.some((s) => s.id === asked)) setStyleId(asked)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the styles.'))
  }, [allowed])

  const load = useCallback(async () => {
    if (!styleId) return setData(null)
    setLoading(true)
    setError(null)
    try {
      const q = colour ? `?colour=${encodeURIComponent(colour)}` : ''
      setData((await api.get<{ data: Costing }>(`/production/style-costing/${styleId}${q}`)).data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the costing.')
    } finally {
      setLoading(false)
    }
  }, [styleId, colour])

  useEffect(() => {
    void load()
  }, [load])

  const picked = styles.find((s) => s.id === styleId)
  const costed = useMemo(() => (data?.colours ?? []).filter((c) => c.bom), [data])
  const range = (pick: (c: ColourCosting) => number | null | undefined) => {
    const vals = costed.map(pick).filter((v): v is number => v != null)
    if (!vals.length) return null
    const lo = Math.min(...vals)
    const hi = Math.max(...vals)
    return lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`
  }

  if (!allowed) {
    return (
      <div className="space-y-5">
        <div className="page-header">
          <div>
            <h1 className="page-title text-xl sm:text-2xl">Style Costing</h1>
            <p className="page-subtitle">A style&rsquo;s BOM costing, its manufacturing orders and what they cost.</p>
          </div>
        </div>
        <div className="glass-card flex items-start gap-3 p-4">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <p className="text-sm">This screen shows costs and margins. Ask an administrator for <b>See costs &amp; margins</b> in Settings → People → Roles &amp; access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Style Costing</h1>
          <p className="page-subtitle">One style&rsquo;s costing: its BOM for each colour now, and every version before it.</p>
        </div>
        <button className="btn-ghost" onClick={() => void load()} disabled={loading || !styleId} aria-label="Refresh" title="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>

      {/* The style, then the colour. */}
      <div className="glass-card flex flex-wrap items-end gap-3 p-4">
        <label className="block w-full sm:w-96">
          <span className="form-label">Style</span>
          <SmartSelect
            className="form-input"
            value={styleId}
            onChange={(e) => {
              setStyleId(e.target.value)
              setColour('')
            }}
            aria-label="Style"
          >
            <option value="">Pick a style (code or name)…</option>
            {styles.map((s) => (
              <option key={s.id} value={s.id} data-sub={`${s.boms} BOM${s.boms === 1 ? '' : 's'}${s.brand ? ` · ${s.brand}` : ''}`}>
                {s.code} — {s.name}
              </option>
            ))}
          </SmartSelect>
        </label>
        {picked && picked.colours.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-1" role="radiogroup" aria-label="Colour">
            <span className="text-muted-foreground mr-1 text-xs font-medium">Colour</span>
            {['', ...picked.colours].map((c) => (
              <button
                key={c || 'all'}
                type="button"
                role="radio"
                aria-checked={colour === c}
                onClick={() => setColour(c)}
                className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${colour === c ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}
              >
                {c || 'All colours'}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}

      {!styleId ? (
        <div className="glass-card px-4 py-14 text-center">
          <Calculator size={28} className="text-muted-foreground mx-auto" />
          <p className="text-foreground mt-2 text-sm font-medium">Pick a style to see its costing.</p>
          <p className="text-muted-foreground mt-1 text-sm">Styles in production with a BOM are listed, by code or name.</p>
        </div>
      ) : !data ? (
        <div className="space-y-3">
          <div className="skeleton h-24 w-full rounded-xl" />
          <div className="skeleton h-48 w-full rounded-xl" />
        </div>
      ) : (
        <>
          {/* What the style is. */}
          <div className="glass-card flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-sm">
            <span className="flex items-center gap-2 font-semibold">
              <Shirt size={15} className="text-primary" />
              <span className="font-mono text-teal-400">{data.style.code}</span> {data.style.name}
            </span>
            <span className="text-muted-foreground">Brand: <span className="text-foreground">{data.style.brand ?? 'not set'}</span></span>
            {data.style.garment && <span className="text-muted-foreground">Garment: <span className="text-foreground">{data.style.garment}</span></span>}
            <span className="text-muted-foreground">Size run: <span className="text-foreground">{data.style.sizeRun ?? 'none'}</span></span>
            <span className="text-muted-foreground">Colours: <span className="text-foreground">{data.style.colours.join(', ') || 'none'}</span></span>
          </div>

          {/* The figures, across the colours shown. */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { icon: Calculator, label: 'Cost per piece', value: range((c) => c.bom?.cost), sub: costed.length > 1 ? 'lowest – highest colour' : 'approved BOM, now' },
              { icon: Tag, label: 'Selling price', value: range((c) => c.bom?.price), sub: 'per piece, before GST' },
              { icon: Layers, label: 'Margin', value: (() => { const vals = costed.map((c) => c.bom?.margin).filter((v): v is number => v != null); return vals.length ? (Math.min(...vals) === Math.max(...vals) ? pct(vals[0]) : `${pct(Math.min(...vals))} – ${pct(Math.max(...vals))}`) : null })(), sub: 'of the selling price' },
              { icon: History, label: 'BOM versions', value: String(data.versions.length), sub: `${data.versions.filter((v) => v.status === 'APPROVED').length} approved · ${data.versions.filter((v) => v.status === 'DRAFT').length} draft` },
            ].map((f) => (
              <div key={f.label} className="glass-card p-4">
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <f.icon size={13} /> {f.label}
                </p>
                <p className="text-foreground mt-1 text-lg font-bold tabular-nums sm:text-2xl">{f.value == null ? '—' : f.label === 'BOM versions' || f.label === 'Margin' ? f.value : `₹${f.value}`}</p>
                <p className="text-muted-foreground mt-0.5 text-[11px]">{f.sub}</p>
              </div>
            ))}
          </div>

          {/* BOM costing by colour: what each colour costs to make now. */}
          <div className="glass-card overflow-hidden p-0">
            <div className="border-border flex items-center gap-2 border-b px-4 py-3">
              <Calculator size={15} className="text-primary" />
              <h2 className="text-sm font-semibold">BOM costing by colour</h2>
              <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">The BOM approved for each colour now, per piece (₹)</span>
            </div>
            <div className="overflow-x-auto">
              <table className="data-table table-compact w-full min-w-[960px]">
                <thead>
                  <tr className="bg-secondary">
                    <th>Colour</th>
                    <th>BOM</th>
                    <th className="text-right">Material</th>
                    <th className="text-right">Labour</th>
                    <th className="text-right">Overhead</th>
                    <th className="text-right">Cost / pc</th>
                    <th className="text-right">Selling price</th>
                    <th className="text-right">Margin</th>
                    <th>Approved</th>
                  </tr>
                </thead>
                <tbody>
                  {data.colours.map((c) => (
                    <tr key={c.colour ?? 'all'}>
                      <td className="font-medium">{c.colour ?? 'All colours'}</td>
                      {c.bom ? (
                        <>
                          <td className="whitespace-nowrap text-xs">
                            <span className="font-mono">v{c.bom.version}</span>
                            <span className="text-muted-foreground block text-[11px]">
                              {c.bom.forAllColours && c.colour ? 'for all colours · ' : ''}
                              {c.bom.components} components{c.bom.baseSize ? ` · sized on ${c.bom.baseSize}` : ''}
                            </span>
                          </td>
                          <td className="text-right tabular-nums">{money(c.bom.material)}</td>
                          <td className="text-right tabular-nums">{money(c.bom.labour)}</td>
                          <td className="text-right tabular-nums">{money(c.bom.overhead)}</td>
                          <td className="text-right font-semibold tabular-nums">{money(c.bom.cost)}</td>
                          <td className="text-right tabular-nums">{money(c.bom.price)}</td>
                          <td className={`text-right tabular-nums ${c.bom.margin != null && c.bom.margin < 10 ? 'warn-text' : ''}`}>{pct(c.bom.margin)}</td>
                          <td className="whitespace-nowrap text-xs">
                            {c.bom.approvedAt ? formatDate(c.bom.approvedAt) : '—'}
                            {c.bom.approvedBy && <span className="text-muted-foreground block text-[11px]">by {c.bom.approvedBy}</span>}
                          </td>
                        </>
                      ) : (
                        <td colSpan={8} className="text-muted-foreground text-xs">
                          No approved BOM{c.draft ? ` — v${c.draft.version} is a draft, waiting for approval` : ''}.
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Every version, oldest first: how the costing got where it is. */}
          <div className="glass-card overflow-hidden p-0">
            <div className="border-border flex items-center gap-2 border-b px-4 py-3">
              <History size={15} className="text-primary" />
              <h2 className="text-sm font-semibold">BOM version history</h2>
              <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">Oldest first · change is against the version before for the same colours</span>
            </div>
            <div className="overflow-x-auto">
              <table className="data-table table-compact w-full min-w-[1040px]">
                <thead>
                  <tr className="bg-secondary">
                    <th>Version</th>
                    <th>Colours</th>
                    <th>Status</th>
                    <th className="text-right">Material</th>
                    <th className="text-right">Labour</th>
                    <th className="text-right">Overhead</th>
                    <th className="text-right">Cost / pc</th>
                    <th className="text-right">Change</th>
                    <th className="text-right">Selling price</th>
                    <th>Approved</th>
                  </tr>
                </thead>
                <tbody>
                  {data.versions.map((v) => (
                    <tr key={v.id}>
                      <td className="whitespace-nowrap">
                        <span className="font-mono text-xs">v{v.version}</span>
                        {v.copiedFrom && <span className="text-muted-foreground block text-[11px]">from v{v.copiedFrom}</span>}
                      </td>
                      <td className="text-xs">{v.colours.join(', ') || 'All colours'}</td>
                      <td>
                        <span className={STATUS[v.status].cls}>{STATUS[v.status].label}</span>
                      </td>
                      <td className="text-right tabular-nums">{money(v.material)}</td>
                      <td className="text-right tabular-nums">{money(v.labour)}</td>
                      <td className="text-right tabular-nums">{money(v.overhead)}</td>
                      <td className="text-right font-semibold tabular-nums">{money(v.cost)}</td>
                      <td className="whitespace-nowrap text-right text-xs tabular-nums">
                        {v.costChange == null ? (
                          <span className="text-muted-foreground">first</span>
                        ) : v.costChange === 0 ? (
                          <span className="text-muted-foreground">no change</span>
                        ) : (
                          <span className={`inline-flex items-center gap-0.5 ${v.costChange > 0 ? 'text-destructive' : 'text-emerald-500'}`} title={`Against v${v.previousVersion}`}>
                            {v.costChange > 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                            {v.costChange > 0 ? '+' : '−'}
                            {money(Math.abs(v.costChange))}
                          </span>
                        )}
                      </td>
                      <td className="text-right tabular-nums">{money(v.price)}</td>
                      <td className="whitespace-nowrap text-xs">
                        {v.approvedAt ? formatDate(v.approvedAt) : <span className="text-muted-foreground">—</span>}
                        {v.approvedBy && <span className="text-muted-foreground block text-[11px]">by {v.approvedBy}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
