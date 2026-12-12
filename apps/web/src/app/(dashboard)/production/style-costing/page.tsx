'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowDownRight, ArrowUpRight, Boxes, Calculator, FileSpreadsheet, Factory, History, Layers, RefreshCw, Scale, Search, Shirt, Tag, Users } from 'lucide-react'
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

/** One MO of the style: who it is for, its pieces and its estimated cost. */
interface OrderRow {
  id: string
  moNumber: string
  status: string
  date: string
  soNumber: string | null
  customerId: string | null
  customer: string
  jobWork: boolean
  colours: string[]
  versions: string[]
  planned: number
  made: number
  madeB: number
  /** Pieces planned × the cost per piece of each line's BOM version. */
  estimate: number
  /** False when a line has no BOM with a cost: the estimate leaves it out. */
  costed: boolean
  /** The BOM's labour and overhead for the pieces planned (no actual labour is recorded yet). */
  labourOverhead: number
  /** This style's share of the MO's pieces: below 1 when the MO makes other styles too. */
  share: number
  /** Material issued less floor returns, at stock cost (this style's share). */
  actualMaterial: number
  /** Job workers' processing bills before GST (this style's share). */
  jobWorkBilled: number
  /** Material + job work + the BOM's labour and overhead. */
  actual: number
}

/** One material on one MO: planned from its material plan, and issued less returns (this style's share). */
interface MaterialRow {
  moId: string
  item: { id: string; code: string; name: string; designNo: string | null; color: string | null; uom: string | null; places: number; category: string }
  /** OWNED, or CUSTOMER_OWNED: a job-work customer's material, at no value to us. */
  ownership: string
  planned: number
  /** Extra approved for the MO on top of the BOM: it is in what was issued, not in what was planned. */
  extra: number
  issued: number
  /** What was issued less returns, at the cost it left the store at (₹). */
  value: number
}

interface Costing {
  style: { id: string; code: string; name: string; garment: string | null; brand: string | null; sizeRun: string | null; colours: string[] }
  colours: ColourCosting[]
  versions: VersionRow[]
  orders: OrderRow[]
  materials: MaterialRow[]
}

const STATUS: Record<VersionRow['status'], { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  DRAFT: { label: 'Draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}

const MO_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  RELEASED: 'Released',
  CUTTING: 'Cutting',
  STITCHING: 'Stitching',
  FINISHING: 'Finishing',
  QC: 'QC',
  PACKING: 'Packing',
  COMPLETED: 'Completed',
  CLOSED: 'Closed',
}
const pcs = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const money = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const pct = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`)
/** A material's quantity, to as many places as its unit carries. */
const qty = (n: number, places: number) => n.toLocaleString('en-IN', { maximumFractionDigits: Math.max(0, places) })

/**
 * Production → Style Costing (12 Dec 2026, the owner): one style's costing in
 * one place. Step 1: the BOM approved for each colour now — material, labour,
 * overhead, cost and price per piece — and every version's figures, with
 * what each changed the cost by. Its MOs, customers and actual cost follow.
 */
export default function StyleCostingPage() {
  const allowed = can('production.style-costing', 'view') && can('masters.costing', 'view')
  const mayExport = can('production.style-costing', 'export')
  const [styles, setStyles] = useState<StyleChoice[]>([])
  const [styleId, setStyleId] = useState('')
  const [colour, setColour] = useState('')
  const [data, setData] = useState<Costing | null>(null)
  // The MO filters: number, customer, and the date it was made between.
  const [moQuery, setMoQuery] = useState('')
  const [customerKey, setCustomerKey] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  // Material use: 'done' (completed MOs), 'all' (so far), or one MO's id; empty: completed when there are any.
  const [matScope, setMatScope] = useState('')
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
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
  const keyOf = (o: OrderRow) => o.customerId ?? o.customer
  const orders = useMemo(
    () =>
      (data?.orders ?? []).filter(
        (o) =>
          (!moQuery.trim() || o.moNumber.toLowerCase().includes(moQuery.trim().toLowerCase()) || (o.soNumber ?? '').toLowerCase().includes(moQuery.trim().toLowerCase())) &&
          (!customerKey || keyOf(o) === customerKey) &&
          (!from || o.date.slice(0, 10) >= from) &&
          (!to || o.date.slice(0, 10) <= to),
      ),
    [data, moQuery, customerKey, from, to],
  )
  const customerChoices = useMemo(() => {
    const m = new Map<string, string>()
    for (const o of data?.orders ?? []) m.set(keyOf(o), o.customer)
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [data])
  // By customer: summed from the MOs the filters leave.
  const byCustomer = useMemo(() => {
    const m = new Map<string, { key: string; customer: string; orders: number; planned: number; made: number; estimate: number }>()
    for (const o of orders) {
      const c = m.get(keyOf(o)) ?? { key: keyOf(o), customer: o.customer, orders: 0, planned: 0, made: 0, estimate: 0 }
      c.orders += 1
      c.planned += o.planned
      c.made += o.made + o.madeB
      c.estimate += o.estimate
      m.set(c.key, c)
    }
    return [...m.values()].sort((a, b) => b.planned - a.planned)
  }, [orders])
  const totals = orders.reduce(
    (t, o) => ({
      planned: t.planned + o.planned,
      made: t.made + o.made + o.madeB,
      estimate: t.estimate + o.estimate,
      material: t.material + o.actualMaterial,
      jobWork: t.jobWork + o.jobWorkBilled,
      labourOverhead: t.labourOverhead + o.labourOverhead,
      actual: t.actual + o.actual,
    }),
    { planned: 0, made: 0, estimate: 0, material: 0, jobWork: 0, labourOverhead: 0, actual: 0 },
  )
  /** Actual less estimated, in ₹ and as a share of the estimate: positive is over. */
  const gap = (actual: number, estimate: number) => {
    const d = actual - estimate
    return { d, pct: estimate > 0 ? (d / estimate) * 100 : null }
  }
  const gapCell = (actual: number, estimate: number) => {
    const { d, pct: p } = gap(actual, estimate)
    if (estimate <= 0) return <span className="text-muted-foreground">—</span>
    if (Math.abs(d) < 0.005) return <span className="text-muted-foreground">on estimate</span>
    return (
      <span className={`inline-flex items-center gap-0.5 ${d > 0 ? 'text-destructive' : 'text-emerald-500'}`}>
        {d > 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
        {d > 0 ? '+' : '−'}
        {money(Math.abs(d))}
        {p != null && <span className="text-muted-foreground ml-1">({d > 0 ? '+' : '−'}{Math.abs(p).toFixed(1)}%)</span>}
      </span>
    )
  }
  const OPEN = new Set(['DRAFT', 'RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING'])
  // The difference means something only once an MO is done: an open one has not used all it will yet.
  const done = orders.filter((o) => !OPEN.has(o.status))
  const doneTotals = done.reduce((t, o) => ({ estimate: t.estimate + o.estimate, actual: t.actual + o.actual }), { estimate: 0, actual: 0 })
  // A material planned for an MO that the store never issued: its actual cost leaves that material out.
  const notIssued = new Map<string, number>()
  for (const m of data?.materials ?? []) if (m.planned > 0 && Math.abs(m.issued) < 0.0005) notIssued.set(m.moId, (notIssued.get(m.moId) ?? 0) + 1)
  const filtered = Boolean(moQuery.trim() || customerKey || from || to)

  // Material use and wastage: the MOs above (as filtered), completed ones by default, summed item by item.
  const scope = matScope === 'all' || (matScope === 'done' && done.length) || orders.some((o) => o.id === matScope) ? matScope : done.length ? 'done' : 'all'
  const scopeMos = scope === 'all' ? orders : scope === 'done' ? done : orders.filter((o) => o.id === scope)
  // An MO still in production has not drawn all its material: short of plan is not a saving yet.
  const soFar = scopeMos.some((o) => OPEN.has(o.status))
  const inScope = new Set(scopeMos.map((o) => o.id))
  const matSum = new Map<string, Omit<MaterialRow, 'moId'> & { key: string }>()
  for (const m of data?.materials ?? []) {
    if (!inScope.has(m.moId)) continue
    const key = `${m.item.id}|${m.ownership}`
    const a = matSum.get(key) ?? { key, item: m.item, ownership: m.ownership, planned: 0, extra: 0, issued: 0, value: 0 }
    a.planned += m.planned
    a.extra += m.extra
    a.issued += m.issued
    a.value += m.value
    matSum.set(key, a)
  }
  const matRows = [...matSum.values()]
    .map((a) => {
      const diff = Math.abs(a.issued - a.planned) < 0.0005 ? 0 : a.issued - a.planned
      // The difference valued at the rate it was issued at; nothing issued, no rate.
      const rate = a.issued > 0.0005 ? a.value / a.issued : null
      return { ...a, diff, diffPct: a.planned > 0 ? (diff / a.planned) * 100 : null, diffValue: rate == null ? null : diff * rate }
    })
    .sort((x, y) => (y.diffValue ?? 0) - (x.diffValue ?? 0) || x.item.code.localeCompare(y.item.code))
  const matTotals = matRows.reduce(
    (t, r) => ({ value: t.value + r.value, over: t.over + Math.max(0, r.diffValue ?? 0), net: t.net + (r.diffValue ?? 0) }),
    { value: 0, over: 0, net: 0 },
  )
  const costed = useMemo(() => (data?.colours ?? []).filter((c) => c.bom), [data])

  /**
   * The screen as a workbook: a Summary of the style and the filters, then one
   * sheet per table — the MOs as filtered, and their material MO by MO.
   */
  const exportExcel = async () => {
    if (!data) return
    setExporting(true)
    setError(null)
    try {
      const XLSX = await import('xlsx')
      const book = XLSX.utils.book_new()
      const sheet = (rows: Array<Record<string, string | number>>, widths: number[], name: string) => {
        const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '': 'Nothing to show' }])
        ws['!cols'] = widths.map((wch) => ({ wch }))
        XLSX.utils.book_append_sheet(book, ws, name)
      }
      const r2 = (n: number) => Math.round(n * 100) / 100
      const r3 = (n: number) => Math.round(n * 1000) / 1000
      const customerName = customerChoices.find(([k]) => k === customerKey)?.[1]
      const shown = new Set(orders.map((o) => o.id))
      const moNo = new Map(orders.map((o) => [o.id, o.moNumber]))
      const mats = data.materials.filter((m) => shown.has(m.moId))

      const summary: Array<[string, string | number]> = [
        ['Style', data.style.code],
        ['Name', data.style.name],
        ['Brand', data.style.brand ?? ''],
        ['Garment', data.style.garment ?? ''],
        ['Colour', colour || 'All colours'],
        ['MO or SO no.', moQuery.trim() || 'Any'],
        ['Customer', customerName ?? 'Every customer'],
        ['MOs made from', from || 'Any date'],
        ['MOs made to', to || 'Any date'],
        ['Exported on', formatDate(new Date().toISOString())],
        ['', ''],
        ['Manufacturing orders', orders.length],
        ['  of them completed', done.length],
        ['Pieces planned', totals.planned],
        ['Pieces made', totals.made],
        ['Estimated cost (BOM), ₹', r2(totals.estimate)],
        ['Material issued, ₹', r2(totals.material)],
        ['Job work bills, ₹', r2(totals.jobWork)],
        ['Labour & overhead (BOM), ₹', r2(totals.labourOverhead)],
        ['Actual cost so far, ₹', r2(totals.actual)],
        ['Actual less estimated, completed MOs, ₹', done.length ? r2(doneTotals.actual - doneTotals.estimate) : 'None completed'],
      ]
      const ws = XLSX.utils.aoa_to_sheet([['Style Costing', ''], ...summary])
      ws['!cols'] = [{ wch: 40 }, { wch: 34 }]
      XLSX.utils.book_append_sheet(book, ws, 'Summary')

      sheet(
        data.colours.map((c) => ({
          Colour: c.colour ?? 'All colours',
          'BOM version': c.bom ? `v${c.bom.version}` : 'No approved BOM',
          'For all colours': c.bom ? (c.bom.forAllColours ? 'Yes' : 'No') : '',
          'Material / pc': c.bom ? c.bom.material : '',
          'Labour / pc': c.bom ? c.bom.labour : '',
          'Overhead / pc': c.bom ? c.bom.overhead : '',
          'Cost / pc': c.bom ? c.bom.cost : '',
          'Selling price': c.bom?.price ?? '',
          'Margin %': c.bom?.margin ?? '',
          'Approved on': c.bom?.approvedAt ? formatDate(c.bom.approvedAt) : '',
          'Approved by': c.bom?.approvedBy ?? '',
          'Draft waiting': c.draft ? `v${c.draft.version}` : '',
        })),
        [16, 16, 14, 13, 12, 13, 11, 13, 10, 13, 18, 13],
        'BOM by colour',
      )

      sheet(
        orders.map((o) => {
          const madeAll = o.made + o.madeB
          return {
            MO: o.moNumber,
            Date: formatDate(o.date),
            For: o.customer,
            'SO no.': o.soNumber ?? '',
            'Job work': o.jobWork ? 'Yes' : '',
            Colours: o.colours.join(', '),
            Status: MO_STATUS[o.status] ?? o.status,
            BOM: o.versions.map((v) => `v${v}`).join(', '),
            'Pieces planned': o.planned,
            'Pieces made': madeAll,
            'Of them B-grade': o.madeB,
            'Share of the MO %': Math.round(o.share * 1000) / 10,
            'Estimated (BOM)': o.estimate,
            'Material issued': o.actualMaterial,
            'Job work bills': o.jobWorkBilled,
            'Labour & overhead': o.labourOverhead,
            Actual: o.actual,
            'Actual less estimated': OPEN.has(o.status) ? 'In progress' : r2(o.actual - o.estimate),
            'Actual / pc made': madeAll > 0 ? r2(o.actual / madeAll) : '',
          }
        }),
        [15, 11, 26, 15, 9, 18, 11, 10, 9, 9, 9, 10, 13, 13, 12, 13, 12, 14, 12],
        'MOs',
      )

      sheet(
        mats.map((m) => {
          const diff = r3(m.issued - m.planned)
          const rate = m.issued > 0.0005 ? m.value / m.issued : null
          return {
            MO: moNo.get(m.moId) ?? '',
            'Item code': m.item.code,
            'Item name': m.item.name,
            'Design No.': m.item.designNo ?? '',
            Colour: m.item.color ?? '',
            Category: m.item.category,
            Whose: m.ownership === 'CUSTOMER_OWNED' ? "Customer's" : 'Our own',
            Unit: m.item.uom ?? '',
            'Planned (BOM)': m.planned,
            'Extra approved': m.extra || '',
            'Issued less returns': m.issued,
            Difference: diff,
            'Difference %': m.planned > 0 ? Math.round((diff / m.planned) * 1000) / 10 : '',
            'Issued value': m.value,
            'Difference value': rate == null ? '' : r2(diff * rate),
          }
        }),
        [15, 16, 32, 12, 12, 24, 11, 7, 12, 11, 13, 11, 11, 12, 13],
        'Material by MO',
      )

      sheet(
        byCustomer.map((c) => ({
          Customer: c.customer,
          MOs: c.orders,
          'Pieces planned': c.planned,
          'Pieces made': c.made,
          'Estimated cost': r2(c.estimate),
          'Cost / pc': c.planned > 0 ? r2(c.estimate / c.planned) : '',
        })),
        [30, 7, 13, 12, 14, 10],
        'By customer',
      )

      sheet(
        data.versions.map((v) => ({
          Version: `v${v.version}`,
          'Copied from': v.copiedFrom ? `v${v.copiedFrom}` : '',
          Colours: v.colours.join(', ') || 'All colours',
          Status: STATUS[v.status].label,
          'Material / pc': v.material,
          'Labour / pc': v.labour,
          'Overhead / pc': v.overhead,
          'Cost / pc': v.cost,
          Change: v.costChange ?? '',
          'Selling price': v.price ?? '',
          'Approved on': v.approvedAt ? formatDate(v.approvedAt) : '',
          'Approved by': v.approvedBy ?? '',
        })),
        [9, 11, 24, 10, 13, 12, 13, 11, 10, 13, 13, 18],
        'BOM versions',
      )

      const day = new Date().toLocaleDateString('en-CA')
      const stem = [data.style.code, colour].filter(Boolean).join('-').replace(/[^A-Za-z0-9-]+/g, '-')
      XLSX.writeFile(book, `style-costing-${stem}-${day}.xlsx`)
    } catch {
      setError('The Excel file could not be made.')
    } finally {
      setExporting(false)
    }
  }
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
          <p className="page-subtitle">One style&rsquo;s costing: its BOM for each colour, its manufacturing orders and customers, and every BOM version.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {mayExport && data && styleId && (
            <button className="btn-secondary" onClick={() => void exportExcel()} disabled={exporting} title="The screen as filtered, as an Excel file">
              <FileSpreadsheet size={15} />
              {exporting ? 'Making…' : 'Excel'}
            </button>
          )}
          <button className="btn-ghost" onClick={() => void load()} disabled={loading || !styleId} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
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
              setCustomerKey('')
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
        {styleId && data && data.orders.length > 0 && (
          <div className="border-border flex w-full flex-wrap items-center gap-2 border-t pt-3">
            <span className="text-muted-foreground mr-1 text-xs font-medium">MOs</span>
            <div className="bg-field border-field-edge flex w-full items-center gap-2 rounded-lg border px-3 py-1.5 sm:w-48">
              <Search size={14} className="text-muted-foreground shrink-0" />
              <input className="text-foreground placeholder:text-muted-foreground w-full border-0 bg-transparent text-sm outline-none" placeholder="MO or SO no." value={moQuery} onChange={(e) => setMoQuery(e.target.value)} aria-label="MO or SO number" />
            </div>
            <SmartSelect className="form-input h-9 w-full sm:w-52" value={customerKey} onChange={(e) => setCustomerKey(e.target.value)} aria-label="Customer">
              <option value="">Every customer</option>
              {customerChoices.map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </SmartSelect>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              From
              <input type="date" className="form-input h-9 w-36" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              To
              <input type="date" className="form-input h-9 w-36" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
            </label>
            {filtered && (
              <button
                type="button"
                className="text-primary text-xs hover:underline"
                onClick={() => {
                  setMoQuery('')
                  setCustomerKey('')
                  setFrom('')
                  setTo('')
                }}
              >
                Clear
              </button>
            )}
            <span className="text-muted-foreground ml-auto text-xs">
              {filtered ? `${orders.length} of ${data.orders.length} MOs` : `${data.orders.length} MO${data.orders.length === 1 ? '' : 's'}`}
            </span>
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

          {/* The style's MOs: who each is for, its pieces and what it is estimated to cost. */}
          <div className="glass-card overflow-hidden p-0">
            <div className="border-border flex items-center gap-2 border-b px-4 py-3">
              <Factory size={15} className="text-primary" />
              <h2 className="text-sm font-semibold">Manufacturing orders</h2>
              <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">{filtered ? 'As filtered above' : 'Every MO of the style'}</span>
            </div>
            {orders.length === 0 ? (
              <p className="text-muted-foreground px-4 py-8 text-center text-sm">
                {(data.orders ?? []).length ? 'No MO matches these filters.' : 'No manufacturing order for this style yet.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table table-compact table-totals w-full min-w-[1040px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>MO</th>
                      <th>Date</th>
                      <th>For</th>
                      <th>Colours</th>
                      <th>Status</th>
                      <th>BOM</th>
                      <th className="text-right">Pieces planned</th>
                      <th className="text-right">Pieces made</th>
                      <th className="text-right">Estimated cost (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => (
                      <tr key={o.id}>
                        <td className="whitespace-nowrap">
                          <a className="text-primary font-mono text-xs hover:underline" href={`/production/orders?open=${o.id}`}>
                            {o.moNumber}
                          </a>
                        </td>
                        <td className="whitespace-nowrap text-xs">{formatDate(o.date)}</td>
                        <td className="text-xs">
                          {o.customer}
                          {(o.soNumber || o.jobWork) && (
                            <span className="text-muted-foreground block text-[11px]">
                              {[o.soNumber, o.jobWork ? 'job work' : null].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </td>
                        <td className="text-xs">{o.colours.join(', ') || '—'}</td>
                        <td className="text-xs">{MO_STATUS[o.status] ?? o.status}</td>
                        <td className="whitespace-nowrap font-mono text-xs">{o.versions.length ? o.versions.map((v) => `v${v}`).join(', ') : <span className="font-sans text-amber-500">none</span>}</td>
                        <td className="text-right tabular-nums">{pcs(o.planned)}</td>
                        <td className="text-right tabular-nums">
                          {pcs(o.made + o.madeB)}
                          {o.madeB > 0 && <span className="text-muted-foreground block text-[11px]">{pcs(o.madeB)} B-grade</span>}
                        </td>
                        <td className="text-right tabular-nums">
                          {!o.costed && o.estimate === 0 ? '—' : money(o.estimate)}
                          {!o.costed && (
                            <span className="block text-[11px] text-amber-500" title="A line has no BOM with a cost">
                              {o.estimate === 0 ? 'no BOM cost' : 'part only'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td colSpan={6}>
                        {orders.length} MO{orders.length === 1 ? '' : 's'}
                        {filtered ? ' (filtered)' : ''}
                      </td>
                      <td className="text-right tabular-nums">{pcs(totals.planned)}</td>
                      <td className="text-right tabular-nums">{pcs(totals.made)}</td>
                      <td className="text-right tabular-nums">{money(totals.estimate)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* What each MO was estimated to cost, against what it has cost so far. */}
          {orders.length > 0 && (
            <div className="glass-card overflow-hidden p-0">
              <div className="border-border flex items-center gap-2 border-b px-4 py-3">
                <Scale size={15} className="text-primary" />
                <h2 className="text-sm font-semibold">Estimated vs actual</h2>
                <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">The MOs above{filtered ? ', as filtered' : ''} · ₹</span>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table table-compact table-totals w-full min-w-[1080px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>MO</th>
                      <th className="text-right">Pieces</th>
                      <th className="text-right">Estimated (BOM)</th>
                      <th className="text-right">Material issued</th>
                      <th className="text-right">Job work bills</th>
                      <th className="text-right">Labour &amp; overhead</th>
                      <th className="text-right">Actual</th>
                      <th className="text-right">Difference</th>
                      <th className="text-right">Actual / pc</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => {
                      const madeAll = o.made + o.madeB
                      // Per piece made; an MO with nothing made yet has no figure per piece.
                      const per = madeAll > 0 ? o.actual / madeAll : null
                      return (
                        <tr key={o.id}>
                          <td className="whitespace-nowrap">
                            <a className="text-primary font-mono text-xs hover:underline" href={`/production/orders?open=${o.id}`}>
                              {o.moNumber}
                            </a>
                            <span className="text-muted-foreground block text-[11px]">
                              {MO_STATUS[o.status] ?? o.status}
                              {OPEN.has(o.status) ? ' · so far' : ''}
                              {o.share < 0.999 ? ` · ${Math.round(o.share * 100)}% of the MO` : ''}
                            </span>
                          </td>
                          <td className="whitespace-nowrap text-right text-xs tabular-nums">
                            {pcs(o.planned)} planned
                            <span className="text-muted-foreground block">{pcs(madeAll)} made</span>
                          </td>
                          <td className="text-right tabular-nums">{o.costed || o.estimate > 0 ? money(o.estimate) : '—'}</td>
                          <td className="text-right tabular-nums">{money(o.actualMaterial)}</td>
                          <td className="text-right tabular-nums">{money(o.jobWorkBilled)}</td>
                          <td className="text-right tabular-nums">{money(o.labourOverhead)}</td>
                          <td className="text-right font-semibold tabular-nums">{money(o.actual)}</td>
                          <td className="whitespace-nowrap text-right text-xs tabular-nums">
                            {OPEN.has(o.status) ? <span className="text-muted-foreground" title="Compared once the MO is completed">in progress</span> : gapCell(o.actual, o.estimate)}
                            {!OPEN.has(o.status) && notIssued.has(o.id) && (
                              <span className="block text-[11px] text-amber-500" title="See Material use & wastage: the store issued none of these, so the actual leaves them out">
                                {notIssued.get(o.id)} material{notIssued.get(o.id) === 1 ? '' : 's'} never issued
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap text-right tabular-nums">
                            {per == null ? '—' : money(per)}
                            {per != null && <span className="text-muted-foreground block text-[11px]">per piece made</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="font-semibold">
                      <td>
                        {orders.length} MO{orders.length === 1 ? '' : 's'}
                      </td>
                      <td className="text-right tabular-nums">{pcs(totals.planned)}</td>
                      <td className="text-right tabular-nums">{money(totals.estimate)}</td>
                      <td className="text-right tabular-nums">{money(totals.material)}</td>
                      <td className="text-right tabular-nums">{money(totals.jobWork)}</td>
                      <td className="text-right tabular-nums">{money(totals.labourOverhead)}</td>
                      <td className="text-right tabular-nums">{money(totals.actual)}</td>
                      <td className="whitespace-nowrap text-right text-xs tabular-nums">
                        {done.length ? gapCell(doneTotals.actual, doneTotals.estimate) : <span className="text-muted-foreground font-normal">none completed</span>}
                        {done.length > 0 && done.length < orders.length && <span className="text-muted-foreground block text-[10px] font-normal">completed MOs only</span>}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="border-border text-muted-foreground border-t px-4 py-2.5 text-[11px]">
                Actual = material issued to the MO less what came back from the floor, at stock cost, plus job workers&rsquo; bills (before GST), plus the
                BOM&rsquo;s labour and overhead (no actual labour is recorded yet). An MO still in production shows its cost so far; the difference is shown once it is completed. An MO that makes other
                styles too is shared by pieces planned.
              </p>
            </div>
          )}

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

          {/* The same MOs, by customer. */}
          {byCustomer.length > 0 && (
            <div className="glass-card overflow-hidden p-0">
              <div className="border-border flex items-center gap-2 border-b px-4 py-3">
                <Users size={15} className="text-primary" />
                <h2 className="text-sm font-semibold">By customer</h2>
                <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">From the MOs above{filtered ? ', as filtered' : ''}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table table-compact w-full min-w-[720px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Customer</th>
                      <th className="text-right">MOs</th>
                      <th className="text-right">Pieces planned</th>
                      <th className="text-right">Pieces made</th>
                      <th className="text-right">Estimated cost (₹)</th>
                      <th className="text-right">Cost / pc (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCustomer.map((c) => (
                      <tr key={c.key}>
                        <td className="font-medium">{c.customer}</td>
                        <td className="text-right tabular-nums">{c.orders}</td>
                        <td className="text-right tabular-nums">{pcs(c.planned)}</td>
                        <td className="text-right tabular-nums">{pcs(c.made)}</td>
                        <td className="text-right tabular-nums">{money(c.estimate)}</td>
                        <td className="text-right tabular-nums">{c.planned > 0 ? money(c.estimate / c.planned) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
          </div>
        </>
      )}
    </div>
  )
}
