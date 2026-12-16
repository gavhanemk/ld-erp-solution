'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, AlertTriangle, Calculator, ClipboardList, HelpCircle, IndianRupee, Package, RefreshCw, Search } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ExportButton } from '@/components/tables/ExportButton'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import { ScrollBothEnds } from '@/components/tables/ScrollBothEnds'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { describeReport, downloadReport } from '@/lib/reportDownload'
import { STYLE_COSTING_EXAMPLE, STYLE_COSTING_GUIDE, STYLE_COSTING_SUMMARY } from '@ld-erp/shared'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

/** Each part of the help window's icon, as the report's column groups. */
const GUIDE_ICON: Record<string, React.ElementType> = {
  'Order & Production': ClipboardList,
  Material: Package,
  'Actual Cost': IndianRupee,
  Losses: AlertTriangle,
  Totals: Calculator,
}
import { REGISTER_GROUPS, dmy, dmyOf, registerTotal, type CostingRegister, type RegisterFigures, type RegisterRow, type StyleChoice } from '@/lib/styleCosting'

/**
 * The columns somebody may turn off on their own screen, as on the purchase
 * lists (owner, 16 Dec 2026). Sr., Style Code, MO No. and Total Actual Cost
 * always stay — without them a row says nothing. The Excel and PDF keep every
 * column.
 */
const LOCKED_COLS = new Set(['sr', 'styleCode', 'moNumber', 'actual'])
const TOGGLEABLE_COLS = REGISTER_GROUPS.flatMap((g) => g.cols)
  .filter((c) => !LOCKED_COLS.has(c.key))
  .map((c) => ({ key: c.key, label: c.head }))
const COLUMNS_STORAGE_KEY = 'style-costing-columns-v1'

const int = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 })
const two = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Each column group's ground, over its heading and its columns' headings. */
const TONE: Record<string, string> = {
  slate: 'bg-slate-500/15',
  sky: 'bg-sky-500/15',
  teal: 'bg-teal-500/15',
  green: 'bg-emerald-500/15',
  rose: 'bg-orange-500/15',
  indigo: 'bg-indigo-500/15',
}
/** An MO's status, as a pill. */
const STATUS_PILL: Record<string, string> = {
  Completed: 'badge-success',
  'Short-Closed': 'badge-warning',
  'In Production': 'badge-info',
  Released: 'badge-purple',
  Planned: 'badge-neutral',
}

/** A figure of a row or of the Grand Total, as its column shows it. */
function figure(key: string, f: RegisterFigures): React.ReactNode {
  const v = f[key as keyof RegisterFigures]
  if (key === 'costPerPc') return v == null ? '' : two(v)
  const kind = REGISTER_GROUPS.flatMap((g) => g.cols).find((c) => c.key === key)?.kind
  return kind === 'int' ? int(v ?? 0) : two(v ?? 0)
}

/**
 * Production → Style Costing: the master style-wise production costing
 * register, laid out as the owner's own sample (14 Dec 2026, "Master Style
 * Costing - Sample Export.xlsx": "create exact same report"). One row per MO
 * of every style the filters leave, in the sample's six column groups — the
 * production record, order and production, material issue and consumption,
 * the actual cost break-up, wastage, damage, rejection and shortage, and the
 * totals against the BOM — with its Grand Total and how the figures are
 * worked out. Its Excel is the sample's design on one sheet; its PDF the same
 * table on A3.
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
  const [data, setData] = useState<CostingRegister | null>(null)
  const [choices, setChoices] = useState<{ customers: Array<[string, string]>; colours: string[] }>({ customers: [], colours: [] })
  const [loading, setLoading] = useState(false)
  // How the report is worked out: a window, one click away however long the table grows.
  const [showHelp, setShowHelp] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  // The columns on, kept in this browser. Every column until somebody turns one off;
  // read after the first paint so the server's page and the browser's agree.
  const [visibleCols, setVisibleCols] = useState<Set<string>>(() => new Set(TOGGLEABLE_COLS.map((c) => c.key)))
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(COLUMNS_STORAGE_KEY)
      if (!saved) return
      const known = new Set(TOGGLEABLE_COLS.map((c) => c.key))
      setVisibleCols(new Set((JSON.parse(saved) as string[]).filter((k) => known.has(k))))
    } catch {
      // A corrupt or blocked store keeps every column.
    }
  }, [])
  const toggleColumn = (key: string) => {
    setVisibleCols((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try {
        window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify([...next]))
      } catch {
        // The choice still holds for the rest of this visit.
      }
      return next
    })
  }
  const resetColumns = () => {
    setVisibleCols(new Set(TOGGLEABLE_COLS.map((c) => c.key)))
    try {
      window.localStorage.removeItem(COLUMNS_STORAGE_KEY)
    } catch {
      // Same as above.
    }
  }
  const isShown = (key: string) => LOCKED_COLS.has(key) || visibleCols.has(key)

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

  /** The filters as the register and its Excel and PDF read them. */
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
      const r = await api.get<{ data: CostingRegister }>(`/production/style-costing/register${qs ? `?${qs}` : ''}`)
      setData(r.data)
      // The pickers offer what the register holds, taken while no customer or colour narrows it.
      if (!customerId && !colour) {
        const customers = new Map<string, string>()
        for (const row of r.data.rows) if (row.customerId) customers.set(row.customerId, row.customer)
        setChoices({
          customers: [...customers.entries()].sort((a, b) => a[1].localeCompare(b[1])),
          colours: [...new Set(r.data.rows.flatMap((row) => row.colours.split(', ').filter(Boolean)))].sort(),
        })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the costing.')
    } finally {
      setLoading(false)
    }
  }, [allowed, qs, customerId, colour])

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

  const rows = data?.rows ?? []
  const total = registerTotal(rows)
  const cols = REGISTER_GROUPS.flatMap((g) => g.cols.map((c) => ({ ...c, tone: g.tone })))
  // What the screen's table shows: the columns left on, and each group over those of its own.
  const shownCols = cols.filter((c) => isShown(c.key))
  const shownGroups = REGISTER_GROUPS.map((g) => ({ ...g, span: g.cols.filter((c) => isShown(c.key)).length })).filter((g) => g.span > 0)
  // The Production Record's columns on: the Grand Total's label sits across them.
  const recordSpan = REGISTER_GROUPS[0].cols.filter((c) => isShown(c.key)).length

  // What the register covers, as the sample's second line says it.
  const covers = useMemo(() => {
    if (!data) return ''
    const parts: string[] = []
    if (data.styles.length === 1) {
      const s = data.styles[0]
      parts.push(`Style: ${s.styleCode} — ${s.styleName}`)
      if (s.activeBoms.length) parts.push(`Active BOM: ${s.activeBoms.map((b) => `${b.version}${b.approvedAt ? ` (${dmyOf(b.approvedAt)})` : ''}`).join(', ')}`)
    } else parts.push(`Styles: ${data.styles.length}`)
    parts.push(`Period: ${data.period.from ? `${dmy(data.period.from)} to ${dmy(data.period.to)}` : `up to ${dmy(data.period.to)}`}`)
    return parts.join('   |   ')
  }, [data])

  /** Excel: the sample's design, every style on one sheet. CSV: the same rows, for another system. */
  const exportList = async (format: ExportFormat) => {
    setError(null)
    setMessage(null)
    try {
      if (format === 'xlsx') {
        setMessage(describeReport(await downloadReport('style-costing', 'xlsx', params)))
        return
      }
      await downloadRows({
        rows,
        name: picked ? `style-costing-${picked.code}` : 'style-costing',
        format,
        columns: cols.map((c) => ({
          header: c.head,
          value: (r: RegisterRow) => {
            if (c.key === 'date') return new Date(r.date)
            if (c.key === 'soNumber') return r.soNumber ?? '—'
            const v = r[c.key as keyof RegisterRow]
            return v == null ? '' : (v as string | number)
          },
        })),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The export could not be made.')
    }
  }

  /** The PDF: the same table, as filtered, on an A3 sheet on its side. */
  const openPrint = () => {
    window.open(`/print/style-costing${qs ? `?${qs}` : ''}`, '_blank', 'noopener')
  }

  if (!allowed) {
    return (
      <div className="space-y-5">
        <div className="page-header">
          <div>
            <h1 className="page-title text-xl sm:text-2xl">Style Costing</h1>
            <p className="page-subtitle">Master style-wise production costing: what every MO cost, against its BOM.</p>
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
          <p className="page-subtitle">Master style-wise production costing: one row per MO — material, labour, job work, overhead, losses and the total actual cost.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className="btn-ghost" onClick={() => setShowHelp(true)} title="How the report is worked out">
            <HelpCircle size={15} />
            <span className="hidden sm:inline">How it&rsquo;s calculated</span>
          </button>
          <ColumnsButton columns={TOGGLEABLE_COLS} visible={visibleCols} onToggle={toggleColumn} onReset={resetColumns} disabled={!data} />
          {mayExport && data && <ExportButton onExport={exportList} onPdf={openPrint} disabled={loading} label={picked ? `Export ${picked.code}` : 'Export'} />}
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
      </div>

      {/* The filters, in one row (owner, 14 Dec 2026): style, colour, customer, SO, MO and dates, each labelled, all one height; on a narrow screen they wrap. */}
      <div className="glass-card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-full sm:w-auto sm:flex-[2_1_14rem]">
            <span className="form-label">Style</span>
            <SmartSelect
              className="form-input h-9"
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
          <label className="block w-full sm:w-auto sm:flex-[1_1_8rem]">
            <span className="form-label">Colour</span>
            <SmartSelect className="form-input h-9" value={colour} onChange={(e) => setColour(e.target.value)} aria-label="Colour">
              <option value="">All colours</option>
              {(picked?.colours.length ? picked.colours : choices.colours).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block w-full sm:w-auto sm:flex-[1.4_1_10rem]">
            <span className="form-label">Customer</span>
            <SmartSelect className="form-input h-9" value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label="Customer">
              <option value="">Every customer</option>
              {choices.customers.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block w-full sm:w-auto sm:flex-[1_1_6.5rem]">
            <span className="form-label">SO No.</span>
            <span className="bg-field border-field-edge flex h-9 items-center gap-2 rounded-lg border px-3">
              <Search size={14} className="text-muted-foreground shrink-0" />
              <input className="text-foreground placeholder:text-muted-foreground w-full min-w-0 border-0 bg-transparent text-sm outline-none" placeholder="SO no." value={soQuery} onChange={(e) => setSoQuery(e.target.value)} aria-label="SO number" />
            </span>
          </label>
          <label className="block w-full sm:w-auto sm:flex-[1_1_6.5rem]">
            <span className="form-label">MO No.</span>
            <span className="bg-field border-field-edge flex h-9 items-center gap-2 rounded-lg border px-3">
              <Search size={14} className="text-muted-foreground shrink-0" />
              <input className="text-foreground placeholder:text-muted-foreground w-full min-w-0 border-0 bg-transparent text-sm outline-none" placeholder="MO no." value={moQuery} onChange={(e) => setMoQuery(e.target.value)} aria-label="MO number" />
            </span>
          </label>
          <label className="block w-full sm:w-auto sm:flex-[1_1_8.75rem]">
            <span className="form-label">From</span>
            <input type="date" className="form-input h-9 w-full" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          </label>
          {/* Clear sits in To's label line, so it never takes a place of its own in the row. */}
          <div className="block w-full sm:w-auto sm:flex-[1_1_8.75rem]">
            <span className="form-label flex items-center justify-between gap-2">
              <label htmlFor="style-costing-to">To</label>
              {filtered && (
                <button type="button" className="text-primary text-xs font-normal hover:underline" onClick={clear}>
                  Clear
                </button>
              )}
            </span>
            <input id="style-costing-to" type="date" className="form-input h-9 w-full" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </div>
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {message && <p className="text-muted-foreground text-xs">{message}</p>}

      {!data ? (
        <div className="skeleton h-64 w-full rounded-xl" />
      ) : (
        <div className="glass-card overflow-hidden p-0">
          <div className="border-border flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-4 py-3">
            <h2 className="text-sm font-semibold">Master Style-wise Production Costing Report</h2>
            <span className="text-muted-foreground text-xs">{covers}</span>
            <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">
              {picked ? (
                <>
                  Export gives {picked.code} only ·{' '}
                  <button type="button" className="text-primary hover:underline" onClick={() => setStyleId('')}>
                    all styles
                  </button>
                </>
              ) : (
                'Pick a style (or click its code) to export that style only'
              )}
            </span>
          </div>
          {rows.length === 0 ? (
            <p className="text-muted-foreground px-4 py-8 text-center text-sm">No MO matches these filters.</p>
          ) : (
            <ScrollBothEnds>
              <table className="data-table table-compact table-totals w-max min-w-full text-xs [&>thead>tr>th]:normal-case [&>thead>tr>th]:tracking-normal">
                <thead>
                  {/* The six column groups, each over its columns. */}
                  <tr>
                    {shownGroups.map((g) => (
                      <th key={g.label} colSpan={g.span} className={`${TONE[g.tone]} text-foreground text-center text-xs font-semibold`}>
                        {g.label}
                      </th>
                    ))}
                  </tr>
                  <tr>
                    {shownCols.map((c) => (
                      <th key={c.key} className={`${TONE[c.tone]} text-foreground max-w-[110px] whitespace-normal align-bottom ${c.kind === 'text' ? '' : 'text-right'}`}>
                        {c.head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.moId}>
                      {shownCols.map((c) => {
                        switch (c.key) {
                          case 'sr':
                            return (
                              <td key={c.key} className="text-right tabular-nums">
                                {r.sr}
                              </td>
                            )
                          case 'styleCode':
                            return (
                              <td key={c.key} className="whitespace-nowrap font-mono">
                                {styleId ? (
                                  r.styleCode
                                ) : (
                                  <button type="button" className="text-primary hover:underline" onClick={() => setStyleId(r.styleId)} title="Show and export this style only">
                                    {r.styleCode}
                                  </button>
                                )}
                              </td>
                            )
                          case 'styleName':
                            return (
                              <td key={c.key} className="min-w-[180px]">
                                {r.styleName}
                              </td>
                            )
                          case 'customer':
                            return (
                              <td key={c.key} className="min-w-[150px]">
                                {r.customer}
                              </td>
                            )
                          case 'soNumber':
                            return (
                              <td key={c.key} className="whitespace-nowrap">
                                {r.soNumber ?? '—'}
                              </td>
                            )
                          case 'moNumber':
                            return (
                              <td key={c.key} className="whitespace-nowrap font-semibold">
                                {r.moNumber}
                              </td>
                            )
                          case 'date':
                            return (
                              <td key={c.key} className="whitespace-nowrap">
                                {dmyOf(r.date)}
                              </td>
                            )
                          case 'colours':
                          case 'bomVersion':
                            return (
                              <td key={c.key} className="whitespace-nowrap">
                                {r[c.key]}
                              </td>
                            )
                          case 'status':
                            return (
                              <td key={c.key} className="whitespace-nowrap">
                                <span className={STATUS_PILL[r.status] ?? 'badge-neutral'}>{r.status}</span>
                              </td>
                            )
                          default:
                            return (
                              <td key={c.key} className={`whitespace-nowrap text-right tabular-nums ${c.key === 'actual' ? 'font-semibold' : ''}`}>
                                {figure(c.key, r)}
                              </td>
                            )
                        }
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary font-semibold">
                    {/* Sr. and Style Code are always on, so the label has its two places and the count the rest. */}
                    <td />
                    <td className="whitespace-nowrap">Grand Total</td>
                    <td colSpan={recordSpan - 2} className="whitespace-nowrap">
                      {rows.length} record{rows.length === 1 ? '' : 's'}
                    </td>
                    {shownCols.slice(recordSpan).map((c) => (
                      <td key={c.key} className="whitespace-nowrap text-right tabular-nums">
                        {figure(c.key, total)}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </ScrollBothEnds>
          )}
        </div>
      )}
      {showHelp && (
        <FormFrame
          icon={HelpCircle}
          title="How Style Costing is calculated"
          subtitle={STYLE_COSTING_SUMMARY}
          width="max-w-3xl"
          onClose={() => setShowHelp(false)}
          footerNote={STYLE_COSTING_EXAMPLE}
          primaryInHeader={false}
          primary={
            <button type="button" className="btn-primary" onClick={() => setShowHelp(false)}>
              Close
            </button>
          }
        >
          {STYLE_COSTING_GUIDE.map((g) => (
            <Section key={g.title} icon={GUIDE_ICON[g.title] ?? HelpCircle} title={g.title}>
              <table className="w-full text-sm">
                <tbody className="divide-border divide-y">
                  {g.rows.map(([term, meaning]) => (
                    <tr key={term}>
                      <td className="text-foreground w-48 py-2 pr-4 align-top font-medium">{term}</td>
                      <td className="text-muted-foreground py-2 align-top">{meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          ))}
        </FormFrame>
      )}
    </div>
  )
}
