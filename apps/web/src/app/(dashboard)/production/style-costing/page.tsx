'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowDownRight, ArrowUpRight, Boxes, Calculator, ClipboardList, Factory, History, Layers, PackageX, Receipt, RefreshCw, Scale, Search, Shirt, TrendingUp, Users } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ExportButton } from '@/components/tables/ExportButton'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { describeReport, downloadReport } from '@/lib/reportDownload'
import {
  MO_STATUS,
  OPEN_MO,
  filterOrders,
  materialsByItem,
  sumFigures,
  type Costing,
  type MasterCosting,
  type MasterFigures,
  type MasterMo,
  type StyleChoice,
  type VersionRow,
} from '@/lib/styleCosting'

const STATUS: Record<VersionRow['status'], { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}
/** An MO's status, or what a row without an MO is. */
const ROW_STATUS: Record<string, string> = { ...MO_STATUS, NOT_STARTED: 'Not in production yet', INVOICED: 'Invoiced, no SO' }

const pcs = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const money = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const pct = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`)
/** A material's quantity, to as many places as its unit carries. */
const qty = (n: number, places: number) => n.toLocaleString('en-IN', { maximumFractionDigits: Math.max(0, places) })

/** Actual less estimated, signed and coloured: positive is over. */
function gapCell(actual: number, estimate: number) {
  const d = actual - estimate
  if (estimate <= 0) return <span className="text-muted-foreground">—</span>
  if (Math.abs(d) < 0.005) return <span className="text-muted-foreground">on estimate</span>
  const p = (d / estimate) * 100
  return (
    <span className={`inline-flex items-center gap-0.5 ${d > 0 ? 'text-destructive' : 'text-emerald-500'}`}>
      {d > 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
      {d > 0 ? '+' : '−'}
      {money(Math.abs(d))}
      <span className="text-muted-foreground ml-1">
        ({d > 0 ? '+' : '−'}
        {Math.abs(p).toFixed(1)}%)
      </span>
    </span>
  )
}

/** A difference already worked out (completed MOs only), as a share of what they were estimated at. */
function diffCell(d: number, base: number) {
  if (base <= 0) return <span className="text-muted-foreground">—</span>
  if (Math.abs(d) < 0.005) return <span className="text-muted-foreground">on estimate</span>
  return (
    <span className={`inline-flex items-center gap-0.5 ${d > 0 ? 'text-destructive' : 'text-emerald-500'}`}>
      {d > 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
      {d > 0 ? '+' : '−'}
      {money(Math.abs(d))}
      <span className="text-muted-foreground ml-1">
        ({d > 0 ? '+' : '−'}
        {Math.abs((d / base) * 100).toFixed(1)}%)
      </span>
    </span>
  )
}

/** An amount with its sign: +1,250.00, −80.00. */
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`

/** A margin, coloured: red when below cost. */
const marginCell = (m: number, invoiced: number) =>
  invoiced > 0 ? <span className={m < 0 ? 'text-destructive' : 'text-emerald-500'}>{money(m)}</span> : <span className="text-muted-foreground">—</span>

/**
 * Production → Style Costing: the master report (14 Dec 2026, the owner:
 * "every style's costing in one report; filters to see their data"). Every
 * style with an MO or a sales order, narrowed by style, colour, customer, SO,
 * MO and dates: the summary, one row per style, the cost heads and losses,
 * one row per MO grouped by style, and the customers. Picked down to one
 * style, its BOM by colour, material use and BOM versions follow. Its Excel
 * is two sheets — Style-wise and MO-wise — and its PDF one row per style.
 */
export default function StyleCostingPage() {
  const allowed = can('production.style-costing', 'view') && can('masters.costing', 'view')
  const mayExport = can('production.style-costing', 'export')
  const [styles, setStyles] = useState<StyleChoice[]>([])
  const [styleId, setStyleId] = useState('')
  const [colour, setColour] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [soQuery, setSoQuery] = useState('')
  const [moQuery, setMoQuery] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  // The SO and MO numbers as typed, asked for once typing stops.
  const [typed, setTyped] = useState({ so: '', mo: '' })
  const [master, setMaster] = useState<MasterCosting | null>(null)
  // One style's own detail, when one is picked.
  const [data, setData] = useState<Costing | null>(null)
  const [choices, setChoices] = useState<{ customers: Array<[string, string]>; colours: string[] }>({ customers: [], colours: [] })
  // Cost breakdown and losses: every MO (as the summary counts them), or completed MOs only.
  const [costScope, setCostScope] = useState<'all' | 'done'>('all')
  // Material use: 'done', 'all', or one MO's id; empty: completed when there are any.
  const [matScope, setMatScope] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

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

  useEffect(() => {
    const t = setTimeout(() => setTyped({ so: soQuery.trim(), mo: moQuery.trim() }), 350)
    return () => clearTimeout(t)
  }, [soQuery, moQuery])

  /** The filters as the master report and its Excel and PDF read them. */
  const params = useMemo(() => {
    const p: Record<string, string> = {}
    if (styleId) p.style = styleId
    if (colour) p.colour = colour
    if (customerId) p.customer = customerId
    if (typed.so) p.so = typed.so
    if (typed.mo) p.mo = typed.mo
    if (from) p.from = from
    if (to) p.to = to
    return p
  }, [styleId, colour, customerId, typed, from, to])
  const qs = new URLSearchParams(params).toString()

  const load = useCallback(async () => {
    if (!allowed) return
    setLoading(true)
    setError(null)
    try {
      const [m, d] = await Promise.all([
        api.get<{ data: MasterCosting }>(`/production/style-costing/master${qs ? `?${qs}` : ''}`),
        styleId ? api.get<{ data: Costing }>(`/production/style-costing/${styleId}${colour ? `?colour=${encodeURIComponent(colour)}` : ''}`) : Promise.resolve(null),
      ])
      setMaster(m.data)
      setData(d?.data ?? null)
      // The pickers offer what the report holds, taken while no customer or colour narrows it.
      if (!customerId && !colour) {
        const customers = new Map<string, string>()
        for (const r of m.data.mos) if (r.customerId) customers.set(r.customerId, r.customer)
        setChoices({
          customers: [...customers.entries()].sort((a, b) => a[1].localeCompare(b[1])),
          colours: [...new Set(m.data.styles.flatMap((s) => s.colours.split(', ').filter(Boolean)))].sort(),
        })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the costing.')
    } finally {
      setLoading(false)
    }
  }, [allowed, qs, styleId, colour, customerId])

  useEffect(() => {
    void load()
  }, [load])

  const picked = styles.find((s) => s.id === styleId)
  const filtered = Boolean(styleId || colour || customerId || soQuery.trim() || moQuery.trim() || from || to)
  const clear = () => {
    setStyleId('')
    setColour('')
    setCustomerId('')
    setSoQuery('')
    setMoQuery('')
    setFrom('')
    setTo('')
  }

  // ── The master report, as filtered ──
  const styleRows = master?.styles ?? []
  const moRows = master?.mos ?? []
  const mos = moRows.filter((r) => r.kind === 'MO')
  const total = sumFigures(styleRows)
  const making = mos.filter((r) => r.made + r.madeB > 0)
  const madeAll = making.reduce((t, r) => t + r.made + r.madeB, 0)
  const perPiece = madeAll > 0 ? making.reduce((t, r) => t + r.actual, 0) / madeAll : null
  const sos = styleRows.reduce((t, s) => t + s.sos, 0)
  const doneCount = styleRows.reduce((t, s) => t + s.mosDone, 0)
  const marginPct = total.invoiced > 0 ? (total.margin / total.invoiced) * 100 : null
  const doneMos = mos.filter((r) => r.done)
  const doneTotal = sumFigures(doneMos)

  const scopeMos = costScope === 'done' ? doneMos : mos
  const scopeOpen = scopeMos.some((r) => !r.done)
  const head = sumFigures(scopeMos)
  const headMade = scopeMos.reduce((t, r) => t + r.made + r.madeB, 0)
  const heads: Array<{ key: string; label: string; est: number | null; actual: number; subtotal?: boolean; total?: boolean }> = [
    { key: 'fabric', label: 'Fabric', est: head.estFabric, actual: head.fabric },
    { key: 'trims', label: 'Trims & accessories', est: head.estTrims, actual: head.trims },
    { key: 'packing', label: 'Packing material', est: head.estPacking, actual: head.packing },
    { key: 'material', label: 'Material', est: head.estMaterial, actual: head.material, subtotal: true },
    { key: 'labour', label: 'Labour', est: head.estLabour, actual: head.labour },
    // A BOM prices an outside step as labour: job work has no estimate of its own.
    { key: 'jobWork', label: 'Job work', est: null, actual: head.jobWork },
    { key: 'overhead', label: 'Overhead', est: head.estOverhead, actual: head.overhead },
    { key: 'total', label: 'Total cost', est: head.estimate, actual: head.actual, total: true },
  ]
  const bomLabour = scopeMos.filter((r) => r.labourBasis === 'BOM').map((r) => r.moNumber)

  // The MO-wise table: each style's rows under a total row of its own.
  const groups = useMemo(() => {
    const by = new Map<string, MasterMo[]>()
    for (const r of moRows) by.set(r.styleId, [...(by.get(r.styleId) ?? []), r])
    return styleRows.map((s) => ({ style: s, rows: by.get(s.styleId) ?? [] }))
  }, [moRows, styleRows])

  // Customer-wise: the same rows, customer by customer.
  const customers = useMemo(() => {
    const by = new Map<string, { key: string; customer: string; styles: Set<string>; sos: Set<string>; mos: number; rows: MasterMo[] }>()
    for (const r of moRows) {
      const key = r.customerId ?? r.customer
      const c = by.get(key) ?? { key, customer: r.customer || '—', styles: new Set<string>(), sos: new Set<string>(), mos: 0, rows: [] }
      c.styles.add(r.styleCode)
      if (r.soNumber) c.sos.add(r.soNumber)
      if (r.kind === 'MO') c.mos += 1
      c.rows.push(r)
      by.set(key, c)
    }
    return [...by.values()].map((c) => ({ ...c, figures: sumFigures(c.rows) })).sort((a, b) => b.figures.actual - a.figures.actual)
  }, [moRows])

  // ── One style's detail, when one is picked ──
  const orders = useMemo(
    () => filterOrders(data?.orders ?? [], { soQuery: typed.so, moQuery: typed.mo, customerKey: customerId, from, to }),
    [data, typed, customerId, from, to],
  )
  const OPEN = OPEN_MO
  const done = orders.filter((o) => !OPEN.has(o.status))
  const scope = matScope === 'all' || (matScope === 'done' && done.length) || orders.some((o) => o.id === matScope) ? matScope : done.length ? 'done' : 'all'
  const scopeOrders = scope === 'all' ? orders : scope === 'done' ? done : orders.filter((o) => o.id === scope)
  const soFar = scopeOrders.some((o) => OPEN.has(o.status))
  const { rows: matRows, totals: matTotals } = materialsByItem(data?.materials ?? [], scopeOrders)

  /** Excel: two sheets — Style-wise and MO-wise — as filtered. CSV: the MO-wise rows, for another system. */
  const exportList = async (format: ExportFormat) => {
    setError(null)
    setMessage(null)
    try {
      if (format === 'xlsx') {
        setMessage(describeReport(await downloadReport('style-costing', 'xlsx', { ...params, section: 'styles' })))
        return
      }
      await downloadRows({
        rows: moRows,
        name: 'style-costing-mo-wise',
        format,
        columns: [
          { header: 'Style No.', value: (r) => r.styleCode },
          { header: 'Style Name', value: (r) => r.styleName },
          { header: 'MO No.', value: (r) => r.moNumber ?? '' },
          { header: 'Date', value: (r) => new Date(r.date) },
          { header: 'Status', value: (r) => ROW_STATUS[r.status] ?? r.status },
          { header: 'Customer', value: (r) => r.customer },
          { header: 'SO No.', value: (r) => r.soNumber ?? '' },
          { header: 'Colours', value: (r) => r.colours },
          { header: 'Pcs Planned', value: (r) => r.planned },
          { header: 'Pcs Made', value: (r) => r.made + r.madeB },
          { header: 'Estimated', value: (r) => r.estimate },
          { header: 'Fabric', value: (r) => r.fabric },
          { header: 'Trims', value: (r) => r.trims },
          { header: 'Packing', value: (r) => r.packing },
          { header: 'Labour', value: (r) => r.labour },
          { header: 'Job Work', value: (r) => r.jobWork },
          { header: 'Overhead', value: (r) => r.overhead },
          { header: 'Actual', value: (r) => r.actual },
          { header: 'Invoiced', value: (r) => r.invoiced },
          { header: 'Gross Margin', value: (r) => r.margin },
        ],
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The export could not be made.')
    }
  }

  /** The PDF: one row per style, as filtered, on its own landscape sheet. */
  const openPrint = () => {
    window.open(`/print/style-costing${qs ? `?${qs}` : ''}`, '_blank', 'noopener')
  }

  if (!allowed) {
    return (
      <div className="space-y-5">
        <div className="page-header">
          <div>
            <h1 className="page-title text-xl sm:text-2xl">Style Costing</h1>
            <p className="page-subtitle">Every style&rsquo;s costing: its orders, what they cost and what they earned.</p>
          </div>
        </div>
        <div className="glass-card flex items-start gap-3 p-4">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <p className="text-sm">This screen shows costs and margins. Ask an administrator for <b>See costs &amp; margins</b> in Settings → People → Roles &amp; access.</p>
        </div>
      </div>
    )
  }

  /** The figures of a row of either table, in the same columns. */
  // Estimated and actual side by side, head by head: the estimate shaded, a rule before each head.
  const EST = 'bg-secondary/50 text-right tabular-nums text-muted-foreground'
  const ACT = 'text-right tabular-nums'
  const GROUP = 'border-border border-l'
  const figureCells = (f: MasterFigures & { difference?: number | null }, made: number, opts: { open?: boolean; base: number }) => (
    <>
      <td className={`${GROUP} text-right tabular-nums`}>{pcs(f.planned)}</td>
      <td className="text-right tabular-nums">{pcs(made)}</td>
      <td className={`${GROUP} ${EST}`}>{money(f.estMaterial)}</td>
      <td className={ACT}>{money(f.material)}</td>
      <td className={`${GROUP} ${EST}`}>{money(f.estLabour)}</td>
      <td className={ACT}>{money(f.labour)}</td>
      <td className={`${GROUP} ${ACT}`}>{money(f.jobWork)}</td>
      <td className={`${GROUP} ${EST}`}>{money(f.estOverhead)}</td>
      <td className={ACT}>{money(f.overhead)}</td>
      <td className={`${GROUP} ${EST} font-semibold`}>{money(f.estimate)}</td>
      <td className={`${ACT} font-semibold`}>{money(f.actual)}</td>
      <td className="whitespace-nowrap text-right text-xs tabular-nums">
        {opts.open ? <span className="text-muted-foreground">in progress</span> : f.difference == null ? <span className="text-muted-foreground">—</span> : diffCell(f.difference, opts.base)}
        {!opts.open && f.difference != null && (Math.abs(f.matQtyVar) >= 0.005 || Math.abs(f.matRateVar) >= 0.005) && (
          <span className="text-muted-foreground block text-[10px]" title="The material part of the difference: used more or less than planned (quantity), or issued at a price other than the BOM's (rate)">
            material: qty {signed(f.matQtyVar)} · rate {signed(f.matRateVar)}
          </span>
        )}
      </td>
      <td className={`${GROUP} text-right tabular-nums`}>{made > 0 ? money(f.actual / made) : '—'}</td>
      <td className="text-right tabular-nums">{f.invoiced ? money(f.invoiced) : <span className="text-muted-foreground">—</span>}</td>
      <td className="text-right tabular-nums">{marginCell(f.margin, f.invoiced)}</td>
    </>
  )
  // Two heading rows: each head over its estimated and actual columns.
  const groupHead = (label: string, span: number) => (
    <th colSpan={span} className={`${GROUP} border-border border-b text-center`}>
      {label}
    </th>
  )
  const figureHeads = (
    <>
      {groupHead('Pieces', 2)}
      {groupHead('Material', 2)}
      {groupHead('Labour', 2)}
      {groupHead('Job work', 1)}
      {groupHead('Overhead', 2)}
      {groupHead('Total cost', 3)}
      <th rowSpan={2} className={`${GROUP} text-right align-bottom`}>
        Actual / pc
      </th>
      <th rowSpan={2} className="text-right align-bottom">
        Invoiced
      </th>
      <th rowSpan={2} className="text-right align-bottom">
        Margin
      </th>
    </>
  )
  const figureSubHeads = (
    <>
      <th className={`${GROUP} text-right`}>Planned</th>
      <th className="text-right">Made</th>
      <th className={`${GROUP} ${EST}`}>Est.</th>
      <th className="text-right">Actual</th>
      <th className={`${GROUP} ${EST}`}>Est.</th>
      <th className="text-right">Actual</th>
      <th className={`${GROUP} text-right`}>Actual</th>
      <th className={`${GROUP} ${EST}`}>Est.</th>
      <th className="text-right">Actual</th>
      <th className={`${GROUP} ${EST}`}>Est. (BOM)</th>
      <th className="text-right">Actual</th>
      <th className="text-right">Difference</th>
    </>
  )
  // The Style-wise table: actual cost only, head by head (the owner, 14 Dec 2026: "show only actual cost per style").
  // Actual / pc as the server and the PDF work it out: the cost of MOs that made pieces over those pieces.
  const actualCells = (f: MasterFigures, made: number, perPc: number | null) => (
    <>
      <td className={`${GROUP} ${ACT}`}>{pcs(made)}</td>
      <td className={`${GROUP} ${ACT}`}>{money(f.material)}</td>
      <td className={ACT}>{money(f.labour)}</td>
      <td className={ACT}>{money(f.jobWork)}</td>
      <td className={ACT}>{money(f.overhead)}</td>
      <td className={`${ACT} font-semibold`}>{money(f.actual)}</td>
      <td className={`${GROUP} ${ACT}`}>{perPc == null ? '—' : money(perPc)}</td>
      <td className={ACT}>{f.invoiced ? money(f.invoiced) : <span className="text-muted-foreground">—</span>}</td>
      <td className={ACT}>{marginCell(f.margin, f.invoiced)}</td>
    </>
  )
  const actualHeads = (
    <>
      <th className={`${GROUP} text-right`}>Pcs made</th>
      <th className={`${GROUP} text-right`}>Material</th>
      <th className="text-right">Labour</th>
      <th className="text-right">Job work</th>
      <th className="text-right">Overhead</th>
      <th className="text-right">Total actual cost</th>
      <th className={`${GROUP} text-right`}>Actual / pc</th>
      <th className="text-right">Invoiced</th>
      <th className="text-right">Margin</th>
    </>
  )

  return (
    <div className="space-y-5">
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Style Costing</h1>
          <p className="page-subtitle">Every style&rsquo;s costing in one report: its orders, what they cost head by head, what was lost and what they earned.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {mayExport && master && (
            <ExportButton onExport={exportList} onPdf={openPrint} disabled={loading} label="Export" />
          )}
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
      </div>

      {/* The filters: every style, or one; then colour, customer, SO, MO and dates. */}
      <div className="glass-card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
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
              <option value="">All styles</option>
              {styles.map((s) => (
                <option key={s.id} value={s.id} data-sub={`${s.boms} BOM${s.boms === 1 ? '' : 's'}${s.brand ? ` · ${s.brand}` : ''}`}>
                  {s.code} — {s.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          {picked && picked.colours.length > 0 ? (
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
          ) : (
            <label className="block w-full sm:w-52">
              <span className="form-label">Colour</span>
              <SmartSelect className="form-input" value={colour} onChange={(e) => setColour(e.target.value)} aria-label="Colour">
                <option value="">All colours</option>
                {choices.colours.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SmartSelect>
            </label>
          )}
        </div>
        <div className="border-border flex w-full flex-wrap items-center gap-2 border-t pt-3">
          <SmartSelect className="form-input h-9 w-full sm:w-56" value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label="Customer">
            <option value="">Every customer</option>
            {choices.customers.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </SmartSelect>
          <div className="bg-field border-field-edge flex w-full items-center gap-2 rounded-lg border px-3 py-1.5 sm:w-36">
            <Search size={14} className="text-muted-foreground shrink-0" />
            <input className="text-foreground placeholder:text-muted-foreground w-full border-0 bg-transparent text-sm outline-none" placeholder="SO no." value={soQuery} onChange={(e) => setSoQuery(e.target.value)} aria-label="SO number" />
          </div>
          <div className="bg-field border-field-edge flex w-full items-center gap-2 rounded-lg border px-3 py-1.5 sm:w-36">
            <Search size={14} className="text-muted-foreground shrink-0" />
            <input className="text-foreground placeholder:text-muted-foreground w-full border-0 bg-transparent text-sm outline-none" placeholder="MO no." value={moQuery} onChange={(e) => setMoQuery(e.target.value)} aria-label="MO number" />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            From
            <input type="date" className="form-input h-9 w-36" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            To
            <input type="date" className="form-input h-9 w-36" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </label>
          {filtered && (
            <button type="button" className="text-primary text-xs hover:underline" onClick={clear}>
              Clear
            </button>
          )}
          <span className="text-muted-foreground ml-auto text-xs">
            {styleRows.length} style{styleRows.length === 1 ? '' : 's'} · {mos.length} MO{mos.length === 1 ? '' : 's'} · {sos} SO{sos === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {message && <p className="text-muted-foreground text-xs">{message}</p>}

      {!master ? (
        <div className="space-y-3">
          <div className="skeleton h-24 w-full rounded-xl" />
          <div className="skeleton h-48 w-full rounded-xl" />
        </div>
      ) : (
        <>
          {/* The summary of everything the filters leave. */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { icon: ClipboardList, label: 'Sales orders', value: String(sos), sub: `${pcs(total.ordered)} pcs ordered · ₹${money(total.orderValue)}` },
              { icon: Factory, label: 'Manufacturing orders', value: String(mos.length), sub: `${doneCount} completed · ${mos.length - doneCount} in production · ${styleRows.length} style${styleRows.length === 1 ? '' : 's'}` },
              { icon: Shirt, label: 'Pieces made', value: pcs(total.made + total.madeB), sub: `of ${pcs(total.planned)} planned · ${pcs(total.cut)} cut · ${pcs(total.madeB)} B-grade` },
              { icon: Calculator, label: 'Estimated cost (BOM)', value: `₹${money(total.estimate)}`, sub: `for ${pcs(total.planned)} pieces planned` },
              { icon: Scale, label: 'Actual cost so far', value: `₹${money(total.actual)}`, sub: perPiece == null ? 'nothing made yet' : `₹${money(perPiece)} a piece made, on average` },
              { icon: Receipt, label: 'Invoiced', value: `₹${money(total.invoiced)}`, sub: `${pcs(total.invoicedQty)} pcs, before GST, less credit notes` },
              {
                icon: TrendingUp,
                label: 'Gross margin',
                value: total.invoiced > 0 ? `₹${money(total.margin)}` : '—',
                sub: total.invoiced > 0 ? `${pct(marginPct)} of invoiced · each order at its own MOs' cost` : 'nothing invoiced yet',
                tone: total.invoiced > 0 ? (total.margin < 0 ? 'text-destructive' : 'text-emerald-500') : '',
              },
              {
                icon: PackageX,
                label: 'Scrapped & B-grade',
                value: `₹${money(total.scrappedValue + total.bGradeValue)}`,
                sub: `${pcs(total.scrapped)} scrapped · ${pcs(total.bGrade)} B-grade · ${pcs(total.damaged + total.rejected)} damaged or rejected`,
              },
            ].map((f) => (
              <div key={f.label} className="glass-card p-4">
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <f.icon size={13} /> {f.label}
                </p>
                <p className={`mt-1 text-lg font-bold tabular-nums sm:text-2xl ${'tone' in f && f.tone ? f.tone : 'text-foreground'}`}>{f.value}</p>
                <p className="text-muted-foreground mt-0.5 text-[11px]">{f.sub}</p>
              </div>
            ))}
          </div>

          {/* Style-wise: one row per style, every style the filters leave. */}
          <div className="glass-card overflow-hidden p-0">
            <div className="border-border flex items-center gap-2 border-b px-4 py-3">
              <Layers size={15} className="text-primary" />
              <h2 className="text-sm font-semibold">Style-wise costing</h2>
              <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">One row per style · ₹ · pick a style to see its detail</span>
            </div>
            {styleRows.length === 0 ? (
              <p className="text-muted-foreground px-4 py-8 text-center text-sm">No style matches these filters.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table table-compact table-totals w-full min-w-[1200px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Sr.</th>
                      <th>Style</th>
                      <th>Colours</th>
                      <th className="text-right">SOs</th>
                      <th className="text-right">MOs</th>
                      {actualHeads}
                      <th className="text-right">Margin %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {styleRows.map((s, i) => (
                      <tr key={s.styleId} className={s.styleId === styleId ? 'bg-primary/5' : undefined}>
                        <td className="tabular-nums">{i + 1}</td>
                        <td className="min-w-[200px]">
                          <button type="button" className="text-primary font-mono text-xs hover:underline" onClick={() => setStyleId(s.styleId)} title="See this style's detail">
                            {s.styleCode}
                          </button>
                          <span className="block text-xs">{s.styleName}</span>
                        </td>
                        <td className="text-xs">{s.colours || '—'}</td>
                        <td className="text-right tabular-nums">{s.sos}</td>
                        <td className="whitespace-nowrap text-right tabular-nums">
                          {s.mos}
                          {s.mos > 0 && <span className="text-muted-foreground block text-[11px]">{s.mosDone} done</span>}
                        </td>
                        {actualCells(s, s.made + s.madeB, s.perPiece)}
                        <td className="text-right tabular-nums">{s.marginPct == null ? '—' : pct(s.marginPct)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td colSpan={3}>
                        {styleRows.length} style{styleRows.length === 1 ? '' : 's'}
                      </td>
                      <td className="text-right tabular-nums">{sos}</td>
                      <td className="text-right tabular-nums">{mos.length}</td>
                      {actualCells(total, total.made + total.madeB, perPiece)}
                      <td className="text-right tabular-nums">{pct(marginPct)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            <p className="border-border text-muted-foreground border-t px-4 py-2.5 text-[11px]">
              Actual = material issued less returns at stock cost + labour (pieces done at each step of our floor × its rate) + job work (bills, else the
              charges booked on returns) + the BOM&rsquo;s overhead on pieces made; an MO still in production counts its cost so far. Pieces made include
              B-grade. Invoiced is before GST, less credit notes; margin = invoiced − pieces invoiced × the actual cost a piece made of the order&rsquo;s own MOs.
            </p>
          </div>

          {/* Cost heads: what the BOM estimated against what was spent, head by head. */}
          {mos.length > 0 && (
            <div className="grid gap-5">
              <div className="glass-card overflow-hidden p-0">
                <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
                  <Calculator size={15} className="text-primary" />
                  <h2 className="mr-auto text-sm font-semibold">Cost breakdown</h2>
                  <SmartSelect className="form-input h-9 w-full sm:w-56" value={costScope} onChange={(e) => setCostScope(e.target.value as 'all' | 'done')} aria-label="Which MOs the cost breakdown covers">
                    <option value="all">All MOs, so far ({mos.length})</option>
                    {doneMos.length > 0 && <option value="done">Completed MOs only ({doneMos.length})</option>}
                  </SmartSelect>
                </div>
                <div className="overflow-x-auto">
                  <table className="data-table table-compact w-full min-w-[620px]">
                    <thead>
                      <tr className="bg-secondary">
                        <th>Cost head</th>
                        <th className="text-right">Estimated ₹</th>
                        <th className="text-right">Actual ₹</th>
                        <th className="text-right">Difference</th>
                        <th className="text-right">Share</th>
                        <th className="text-right">Per pc made ₹</th>
                      </tr>
                    </thead>
                    <tbody>
                      {heads.map((h) => (
                        <Fragment key={h.key}>
                        <tr className={h.total ? 'bg-secondary/60 font-semibold' : h.subtotal ? 'font-semibold' : undefined}>
                          <td className={h.subtotal || h.total ? undefined : 'pl-6'}>{h.label}</td>
                          <td className="text-right tabular-nums">{h.est == null ? <span className="text-muted-foreground">—</span> : money(h.est)}</td>
                          <td className="text-right tabular-nums">{money(h.actual)}</td>
                          <td className="whitespace-nowrap text-right text-xs tabular-nums">
                            {h.est == null ? <span className="text-muted-foreground">—</span> : scopeOpen ? <span className="text-muted-foreground">in progress</span> : gapCell(h.actual, h.est)}
                          </td>
                          <td className="text-right tabular-nums">{head.actual > 0 ? `${((h.actual / head.actual) * 100).toFixed(1)}%` : '—'}</td>
                          <td className="text-right tabular-nums">{headMade > 0 ? money(h.actual / headMade) : '—'}</td>
                        </tr>
                        {/* The material difference on completed MOs, in its two parts. */}
                        {h.key === 'material' &&
                          ([
                            ['from quantity — used more or less than planned', head.matQtyVar],
                            ['from rate — issued at a price other than the BOM’s', head.matRateVar],
                          ] as Array<[string, number]>).map(([label, v]) => (
                            <tr key={label} className="text-muted-foreground text-xs">
                              <td className="pl-10">{label}</td>
                              <td />
                              <td />
                              <td className="whitespace-nowrap text-right tabular-nums">
                                {doneMos.length === 0 ? '—' : Math.abs(v) < 0.005 ? 'nil' : <span className={v > 0 ? 'text-destructive' : 'text-emerald-500'}>{signed(v)}</span>}
                              </td>
                              <td colSpan={2} className="text-[10px]">completed MOs</td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="border-border text-muted-foreground border-t px-4 py-2.5 text-[11px]">
                  Material is estimated from the BOM&rsquo;s quantities size by size, as the plan and the issue take them, at the BOM&rsquo;s rates. Fabric, trims and packing by item category. A BOM prices an outside step as labour, so job work has no estimate of its own.
                  {scopeOpen && ' MOs still in production count so far: pick Completed MOs only to compare with the estimate.'}
                  {bomLabour.length > 0 && ` Labour on ${bomLabour.join(', ')} is the BOM's on pieces made: nothing was recorded on the floor.`}
                </p>
              </div>

              <div className="glass-card overflow-hidden p-0">
                <div className="border-border flex items-center gap-2 border-b px-4 py-3">
                  <PackageX size={15} className="text-primary" />
                  <h2 className="text-sm font-semibold">Losses &amp; wastage</h2>
                  <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">{costScope === 'done' ? 'Completed MOs' : 'All MOs, so far'}</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="data-table table-compact table-totals w-full min-w-[520px]">
                    <thead>
                      <tr className="bg-secondary">
                        <th>What</th>
                        <th className="text-right">Pieces</th>
                        <th className="text-right">Value ₹</th>
                        <th>Valued at</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ['Material issued beyond the plan', null, head.overPlan, 'the rate it was issued at'],
                        ['Damaged at a step', head.damaged, head.damagedValue, 'BOM cost a piece (some reworked)'],
                        ['Rejected at a check', head.rejected, head.rejectedValue, 'BOM cost a piece (some reworked)'],
                        ['Scrapped', head.scrapped, head.scrappedValue, 'BOM cost a piece: lost for good'],
                        ['B-grade', head.bGrade, head.bGradeValue, 'BOM cost a piece: sold for less'],
                      ].map(([label, n, v, how]) => (
                        <tr key={String(label)}>
                          <td>{label}</td>
                          <td className="text-right tabular-nums">{n == null ? <span className="text-muted-foreground">—</span> : pcs(Number(n))}</td>
                          <td className="text-right tabular-nums">{money(Number(v))}</td>
                          <td className="text-muted-foreground text-xs">{how}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="font-semibold">
                        <td>Lost for good</td>
                        <td className="text-right tabular-nums">{pcs(head.scrapped)}</td>
                        <td className="text-right tabular-nums">{money(head.overPlan + head.scrappedValue)}</td>
                        <td className="text-muted-foreground text-xs font-normal">beyond the plan + scrapped</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* MO-wise: every MO, under its style's total row. */}
          {moRows.length > 0 && (
            <div className="glass-card overflow-hidden p-0">
              <div className="border-border flex items-center gap-2 border-b px-4 py-3">
                <Factory size={15} className="text-primary" />
                <h2 className="text-sm font-semibold">MO-wise costing</h2>
                <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">One row per MO, grouped by style · ₹</span>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table table-compact table-totals w-full min-w-[1800px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th rowSpan={2} className="align-bottom">MO</th>
                      <th rowSpan={2} className="align-bottom">Customer</th>
                      <th rowSpan={2} className="align-bottom">SO</th>
                      <th rowSpan={2} className="align-bottom">Colours</th>
                      {figureHeads}
                    </tr>
                    <tr className="bg-secondary">{figureSubHeads}</tr>
                  </thead>
                  <tbody>
                    {groups.map(({ style: s, rows }) => (
                      <Fragment key={s.styleId}>
                        <tr className="bg-secondary/60 font-semibold">
                          <td colSpan={4}>
                            <span className="font-mono text-xs">{s.styleCode}</span> {s.styleName}
                            <span className="text-muted-foreground ml-2 text-[11px] font-normal">
                              {s.mos} MO{s.mos === 1 ? '' : 's'} · {s.sos} SO{s.sos === 1 ? '' : 's'}
                            </span>
                          </td>
                          {figureCells(s, s.made + s.madeB, { base: s.doneEstimate })}
                        </tr>
                        {rows.map((r, i) => (
                          <tr key={r.moId ?? `${s.styleId}-${r.kind}-${i}`}>
                            <td className="whitespace-nowrap pl-6">
                              {r.moId ? (
                                <a className="text-primary font-mono text-xs hover:underline" href={`/production/orders?open=${r.moId}`}>
                                  {r.moNumber}
                                </a>
                              ) : (
                                <span className="text-muted-foreground text-xs">{r.kind === 'SO_ONLY' ? 'No MO yet' : 'No SO'}</span>
                              )}
                              <span className="text-muted-foreground block text-[11px]">
                                {formatDate(r.date)} · {ROW_STATUS[r.status] ?? r.status}
                              </span>
                            </td>
                            <td className="text-xs">{r.customer || '—'}</td>
                            <td className="whitespace-nowrap text-xs">
                              {r.soNumber ?? '—'}
                              {r.salesShared && <span className="text-muted-foreground block text-[10px]">sales shared by pcs</span>}
                            </td>
                            <td className="text-xs">{r.colours || '—'}</td>
                            {figureCells(r, r.made + r.madeB, { open: r.kind === 'MO' && !r.done, base: r.estimate })}
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td colSpan={4}>Grand total</td>
                      {figureCells({ ...total, difference: doneMos.length ? doneTotal.actual - doneTotal.estimate : null }, total.made + total.madeB, { base: doneTotal.estimate })}
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="border-border text-muted-foreground border-t px-4 py-2.5 text-[11px]">
                An MO still in production shows its cost so far. Where an order was made on several MOs, its sales are shared across them by pieces planned. &ldquo;No MO
                yet&rdquo; is an order not in production; &ldquo;No SO&rdquo; is an invoice raised without an order.
              </p>
            </div>
          )}

          {/* Customer-wise: the same, customer by customer. */}
          {customers.length > 0 && (
            <div className="glass-card overflow-hidden p-0">
              <div className="border-border flex items-center gap-2 border-b px-4 py-3">
                <Users size={15} className="text-primary" />
                <h2 className="text-sm font-semibold">Customer-wise</h2>
                <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">Stock and samples as their own rows · ₹</span>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table table-compact table-totals w-full min-w-[1100px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Customer</th>
                      <th className="text-right">Styles</th>
                      <th className="text-right">SOs</th>
                      <th className="text-right">MOs</th>
                      <th className="text-right">Pcs ordered</th>
                      <th className="text-right">Pcs made</th>
                      <th className="text-right">Estimated</th>
                      <th className="text-right">Actual</th>
                      <th className="text-right">Order value</th>
                      <th className="text-right">Invoiced</th>
                      <th className="text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customers.map((c) => (
                      <tr key={c.key}>
                        <td className="font-medium">{c.customer}</td>
                        <td className="text-right tabular-nums">{c.styles.size}</td>
                        <td className="text-right tabular-nums">{c.sos.size}</td>
                        <td className="text-right tabular-nums">{c.mos}</td>
                        <td className="text-right tabular-nums">{pcs(c.figures.ordered)}</td>
                        <td className="text-right tabular-nums">{pcs(c.figures.made + c.figures.madeB)}</td>
                        <td className="text-right tabular-nums">{money(c.figures.estimate)}</td>
                        <td className="text-right font-semibold tabular-nums">{money(c.figures.actual)}</td>
                        <td className="text-right tabular-nums">{money(c.figures.orderValue)}</td>
                        <td className="text-right tabular-nums">{money(c.figures.invoiced)}</td>
                        <td className="text-right tabular-nums">{marginCell(c.figures.margin, c.figures.invoiced)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td>
                        {customers.length} customer{customers.length === 1 ? '' : 's'}
                      </td>
                      <td className="text-right tabular-nums">{styleRows.length}</td>
                      <td className="text-right tabular-nums">{sos}</td>
                      <td className="text-right tabular-nums">{mos.length}</td>
                      <td className="text-right tabular-nums">{pcs(total.ordered)}</td>
                      <td className="text-right tabular-nums">{pcs(total.made + total.madeB)}</td>
                      <td className="text-right tabular-nums">{money(total.estimate)}</td>
                      <td className="text-right tabular-nums">{money(total.actual)}</td>
                      <td className="text-right tabular-nums">{money(total.orderValue)}</td>
                      <td className="text-right tabular-nums">{money(total.invoiced)}</td>
                      <td className="text-right tabular-nums">{marginCell(total.margin, total.invoiced)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* One style picked: its own detail. */}
          {styleId && data && (
            <>
              <div className="glass-card flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-sm">
                <span className="flex items-center gap-2 font-semibold">
                  <Shirt size={15} className="text-primary" />
                  <span className="font-mono text-teal-400">{data.style.code}</span> {data.style.name}
                </span>
                <span className="text-muted-foreground">Brand: <span className="text-foreground">{data.style.brand ?? 'not set'}</span></span>
                {data.style.garment && <span className="text-muted-foreground">Garment: <span className="text-foreground">{data.style.garment}</span></span>}
                <span className="text-muted-foreground">Size run: <span className="text-foreground">{data.style.sizeRun ?? 'none'}</span></span>
                <span className="text-muted-foreground">Colours: <span className="text-foreground">{data.style.colours.join(', ') || 'none'}</span></span>
                <button type="button" className="text-primary ml-auto text-xs hover:underline" onClick={() => setStyleId('')}>
                  Back to all styles
                </button>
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
          {/* Material planned for the MOs against what was issued, item by item: where it went over. */}
          {orders.length > 0 && (
            <div className="glass-card overflow-hidden p-0">
              <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
                <Boxes size={15} className="text-primary" />
                <h2 className="mr-auto text-sm font-semibold">Material use &amp; wastage</h2>
                <SmartSelect className="form-input h-9 w-full sm:w-64" value={scope} onChange={(e) => setMatScope(e.target.value)} aria-label="Which MOs">
                  {done.length > 0 && <option value="done">Completed MOs ({done.length})</option>}
                  <option value="all">All MOs, so far ({orders.length})</option>
                  {orders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.moNumber} · {MO_STATUS[o.status] ?? o.status}
                    </option>
                  ))}
                </SmartSelect>
              </div>
              {matRows.length === 0 ? (
                <p className="text-muted-foreground px-4 py-8 text-center text-sm">No material planned or issued for {scopeMos.length === 1 ? 'this MO' : 'these MOs'} yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="data-table table-compact table-totals w-full min-w-[960px]">
                    <thead>
                      <tr className="bg-secondary">
                        <th>Material</th>
                        <th className="text-right">Planned (BOM)</th>
                        <th className="text-right">Issued less returns</th>
                        <th className="text-right">Difference</th>
                        <th className="text-right">Issued value (₹)</th>
                        <th className="text-right">Difference (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {matRows.map((r) => {
                        const unit = r.item.uom ? ` ${r.item.uom}` : ''
                        const shade = [r.item.designNo, r.item.color].filter(Boolean).join(' · ')
                        const over = r.diff > 0
                        return (
                          <tr key={r.key}>
                            <td>
                              <span className="font-mono text-xs">{r.item.code}</span>
                              {r.ownership === 'CUSTOMER_OWNED' && <span className="badge-neutral ml-1.5">customer&rsquo;s</span>}
                              <span className="block text-xs">{r.item.name}</span>
                              {(shade || r.item.category) && <span className="text-muted-foreground block text-[11px]">{[shade, r.item.category].filter(Boolean).join(' · ')}</span>}
                            </td>
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {r.planned > 0 ? `${qty(r.planned, r.item.places)}${unit}` : <span className="text-muted-foreground">not in BOM</span>}
                            </td>
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {qty(r.issued, r.item.places)}
                              {unit}
                              {r.extra > 0 && <span className="text-muted-foreground block text-[11px]">incl. up to {qty(r.extra, r.item.places)} extra approved</span>}
                            </td>
                            <td className="whitespace-nowrap text-right text-xs tabular-nums">
                              {r.diff === 0 ? (
                                <span className="text-muted-foreground">as planned</span>
                              ) : !soFar && r.planned > 0 && Math.abs(r.issued) < 0.0005 ? (
                                <span className="text-amber-500" title="The store issued none of it to these MOs: the actual cost leaves it out">
                                  none issued
                                </span>
                              ) : !over && soFar ? (
                                <span className="text-muted-foreground" title="The MO is still in production">
                                  {qty(-r.diff, r.item.places)}
                                  {unit} not issued yet
                                </span>
                              ) : (
                                <span className={`inline-flex items-center gap-0.5 ${over ? 'text-destructive' : 'text-emerald-500'}`}>
                                  {over ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                                  {over ? '+' : '−'}
                                  {qty(Math.abs(r.diff), r.item.places)}
                                  {unit}
                                  {r.diffPct != null && (
                                    <span className="text-muted-foreground ml-1">
                                      ({over ? '+' : '−'}
                                      {Math.abs(r.diffPct).toFixed(1)}%)
                                    </span>
                                  )}
                                </span>
                              )}
                            </td>
                            <td className="text-right tabular-nums">{r.ownership === 'CUSTOMER_OWNED' && r.value === 0 ? <span className="text-muted-foreground">—</span> : money(r.value)}</td>
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {r.diffValue == null || r.diff === 0 || (!over && soFar) || Math.abs(r.issued) < 0.0005 ? (
                                <span className="text-muted-foreground">—</span>
                              ) : (
                                <span className={over ? 'text-destructive' : 'text-emerald-500'}>
                                  {over ? '+' : '−'}
                                  {money(Math.abs(r.diffValue))}
                                </span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="font-semibold">
                        <td colSpan={4}>
                          {matRows.length} material{matRows.length === 1 ? '' : 's'} · {scopeMos.length} MO{scopeMos.length === 1 ? '' : 's'}
                          {soFar ? ', so far' : ''}
                        </td>
                        <td className="text-right tabular-nums">{money(matTotals.value)}</td>
                        <td className="whitespace-nowrap text-right tabular-nums">
                          {soFar ? (
                            <>
                              <span className={matTotals.over > 0.005 ? 'text-destructive' : 'text-muted-foreground'}>{matTotals.over > 0.005 ? `+${money(matTotals.over)}` : 'none'}</span>
                              <span className="text-muted-foreground block text-[10px] font-normal">over plan so far</span>
                            </>
                          ) : Math.abs(matTotals.net) < 0.005 ? (
                            <span className="text-muted-foreground">as planned</span>
                          ) : (
                            <>
                              <span className={matTotals.net > 0 ? 'text-destructive' : 'text-emerald-500'}>
                                {matTotals.net > 0 ? '+' : '−'}
                                {money(Math.abs(matTotals.net))}
                              </span>
                              <span className="text-muted-foreground block text-[10px] font-normal">{matTotals.net > 0 ? 'over plan' : 'under plan'}</span>
                            </>
                          )}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              <p className="border-border text-muted-foreground border-t px-4 py-2.5 text-[11px]">
                Planned = the MO&rsquo;s material plan, the one its requisitions are raised from (the BOM by size, after any size changes). Issued = what the
                store handed over less what came back from the floor; extra approved for an MO is in what was issued, not in the plan. The difference is
                valued at the rate the material was issued at; a customer&rsquo;s material on job work has no value to us. &ldquo;None issued&rdquo; on a
                completed MO means the store never issued that material to it, so its actual cost leaves it out. An MO that makes other styles or
                colours too is shared by pieces planned.
              </p>
            </div>
          )}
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
          </div>            </>
          )}
        </>
      )}
    </div>
  )
}
