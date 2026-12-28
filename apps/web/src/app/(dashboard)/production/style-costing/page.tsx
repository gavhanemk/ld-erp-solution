'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  IndianRupee,
  Loader2,
  Package,
  Printer,
  RefreshCw,
  Search,
} from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput, type Suggestion } from '@/components/ui/SuggestInput'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import { ScrollBothEnds } from '@/components/tables/ScrollBothEnds'
import { useEscape } from '@/lib/useEscape'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { describeReport, downloadReport } from '@/lib/reportDownload'
import { STYLE_COSTING_EXAMPLE, STYLE_COSTING_GUIDE, STYLE_COSTING_SUMMARY, styleCostingRollup, type StyleCostingStyle } from '@ld-erp/shared'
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
import { REGISTER_GROUPS, dmy, dmyOf, registerTotal, stylePeriod, type CostingRegister, type RegisterFigures, type RegisterRow, type StyleChoice } from '@/lib/styleCosting'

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

/** A column a style row and an MO row show the same way — everything but Sr., Style Code, SO No., MO No. and Production Date. */
function commonCell(c: { key: string }, obj: RegisterFigures & { styleName: string; customer: string; colours: string; bomVersion: string; status: string }, freeze?: string) {
  switch (c.key) {
    case 'styleName':
      return (
        <td key={c.key} className="min-w-[180px]">
          {obj.styleName}
        </td>
      )
    case 'customer':
      return (
        <td key={c.key} className="min-w-[150px]">
          {obj.customer}
        </td>
      )
    case 'colours':
    case 'bomVersion':
      return (
        <td key={c.key} className="whitespace-nowrap">
          {obj[c.key]}
        </td>
      )
    case 'status':
      return (
        <td key={c.key} className="whitespace-nowrap">
          <span className={STATUS_PILL[obj.status] ?? 'badge-neutral'}>{obj.status}</span>
        </td>
      )
    default:
      return (
        <td key={c.key} data-freeze={freeze} className={`whitespace-nowrap text-right tabular-nums ${c.key === 'actual' ? 'font-semibold' : ''}`}>
          {figure(c.key, obj)}
        </td>
      )
  }
}

/** Each column group's tint, solid-backed for a held heading (TONE's colours at the same 15%). */
const TONE_RGB: Record<string, string> = {
  slate: 'rgb(100 116 139 / 0.15)',
  sky: 'rgb(14 165 233 / 0.15)',
  teal: 'rgb(20 184 166 / 0.15)',
  green: 'rgb(16 185 129 / 0.15)',
  rose: 'rgb(249 115 22 / 0.15)',
  indigo: 'rgb(99 102 241 / 0.15)',
}
const toneVar = (tone: string) => ({ '--tone': TONE_RGB[tone] }) as React.CSSProperties

/**
 * A style's MOs, rolled up one row per colour (owner, 19 Dec 2026: "colour
 * wise separate sub rows like white blue per style") — every MO of that
 * colour added together, the same way the style row adds every one of its
 * MOs together. An MO that itself made more than one colour (its own
 * colourSplit) is shared out between them first.
 *
 * Most pieces made first, then the most ordered, then by name (21 Dec 2026,
 * the owner: a style in 61 colours), so the colours that matter lead and the
 * first few rows are worth reading on their own.
 */
function colourRows(mos: RegisterRow[]) {
  const flat = mos.flatMap((r) => (r.colourSplit.length ? r.colourSplit.map((cf) => ({ ...r, ...cf })) : [{ ...r, itemCode: null }]))
  return styleCostingRollup(flat, (r) => r.colours)
    .map((g) => ({
      ...g,
      colours: g.mos[0]?.colours ?? '—',
      itemCode: g.mos.find((m) => m.itemCode)?.itemCode ?? null,
    }))
    .sort((a, b) => b.producedQty - a.producedQty || b.orderQty - a.orderQty || String(a.colours).localeCompare(String(b.colours)))
}

/** How many colours an open style shows before "Show all". */
const TOP_COLOURS = 10

/**
 * Export, with the owner's two options (16 Dec 2026, Style Costing: "when we
 * export give two options detail mo wise or style wise users will select
 * whatever they want") — asked every time, rather than tied to whatever the
 * screen happens to have expanded.
 */
function StyleExportMenu({
  onExport,
  onPdf,
  disabled,
  label,
}: {
  onExport: (format: ExportFormat, view: 'style' | 'mo') => Promise<void>
  onPdf: (view: 'style' | 'mo') => void
  disabled?: boolean
  label: string
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)

  // Same reasoning as the plain export menu: measured off the button at the
  // moment of the press and drawn into the body, because `.glass-card`'s
  // backdrop-filter makes it the containing block for anything `fixed` inside it.
  const place = () => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const needed = 2 * 28 + 6 * 34 + 20
    const below = window.innerHeight - r.bottom - 12
    setPos({
      top: below < needed && r.top > needed ? r.top - needed - 6 : r.bottom + 6,
      right: Math.max(8, window.innerWidth - r.right),
    })
  }

  useEscape(() => setOpen(false), open)
  useEffect(() => {
    if (!open) return
    const shut = () => setOpen(false)
    window.addEventListener('resize', shut)
    window.addEventListener('scroll', shut, true)
    return () => {
      window.removeEventListener('resize', shut)
      window.removeEventListener('scroll', shut, true)
    }
  }, [open])

  const run = async (view: 'style' | 'mo', format: ExportFormat | 'pdf') => {
    setOpen(false)
    setBusy(`${view}-${format}`)
    try {
      if (format === 'pdf') onPdf(view)
      else await onExport(format, view)
    } finally {
      setBusy(null)
    }
  }

  const ITEM = 'text-foreground hover:bg-secondary flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors'
  const group = (view: 'style' | 'mo', heading: string) => (
    <div key={view}>
      <div className="text-muted-foreground px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider">{heading}</div>
      <button type="button" role="menuitem" className={ITEM} onClick={() => void run(view, 'pdf')}>
        <Printer size={15} className="text-primary shrink-0" /> PDF / Print
      </button>
      <button type="button" role="menuitem" className={ITEM} onClick={() => void run(view, 'xlsx')}>
        <FileSpreadsheet size={15} className="shrink-0 text-emerald-400" /> Excel (.xlsx)
      </button>
      <button type="button" role="menuitem" className={ITEM} onClick={() => void run(view, 'csv')}>
        <FileText size={15} className="text-muted-foreground shrink-0" /> CSV (.csv)
      </button>
    </div>
  )

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled || busy !== null}
        onClick={() => {
          if (open) {
            setOpen(false)
            return
          }
          place()
          setOpen(true)
        }}
        className="btn-ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={busy ? 'Preparing...' : label}
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
        <span className="hidden sm:inline">{busy ? 'Preparing...' : label}</span>
        {!busy && <ChevronDown size={13} className="hidden sm:block" />}
      </button>

      {open &&
        pos &&
        createPortal(
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden />
            <div
              role="menu"
              aria-label={label}
              className="border-border bg-card fixed z-50 min-w-[15rem] overflow-hidden rounded-xl border py-1 shadow-xl"
              style={{ top: pos.top, right: pos.right }}
            >
              {group('style', 'Style-wise · one row per style')}
              <div className="border-border my-1 border-t" role="separator" />
              {group('mo', 'Detail · one row per MO')}
            </div>
          </>,
          document.body
        )}
    </>
  )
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
  // The SO and MO numbers the register holds under the other filters, offered as the boxes are typed in (28 Dec 2026).
  const [numbers, setNumbers] = useState<{ sos: Suggestion[]; mos: Suggestion[] }>({ sos: [], mos: [] })
  const [loading, setLoading] = useState(false)
  // How the report is worked out: a window, one click away however long the table grows.
  const [showHelp, setShowHelp] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // Which styles are open to their MOs (owner, 16 Dec 2026: "overall costing against
  // that style … sub rows will contain all MOs created under that style"). Collapsed
  // to start — a style's own total is the point of the row.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // Styles showing every colour, not only the first TOP_COLOURS (21 Dec 2026).
  const [allColours, setAllColours] = useState<Set<string>>(new Set())
  const toggleAllColours = (id: string) =>
    setAllColours((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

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
      // The numbers offered: taken while no SO or MO number narrows the register, so the list follows the other filters.
      if (!typed.so && !typed.mo) {
        const sos = new Map<string, string>()
        const mos = new Map<string, string>()
        for (const row of r.data.rows) {
          if (row.soNumber && !sos.has(row.soNumber)) sos.set(row.soNumber, row.customer)
          if (!mos.has(row.moNumber)) mos.set(row.moNumber, [row.styleCode, row.soNumber, row.customer].filter(Boolean).join(' · '))
        }
        const list = (m: Map<string, string>) => [...m.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([value, label]) => ({ value, label }))
        setNumbers({ sos: list(sos), mos: list(mos) })
      }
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
  }, [allowed, qs, customerId, colour, typed.so, typed.mo])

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
  // One row per style, each MO rolled into it (owner, 16 Dec 2026) — the screen's only view now.
  const styleRows = useMemo(() => styleCostingRollup(rows), [rows])
  const cols = REGISTER_GROUPS.flatMap((g) => g.cols.map((c) => ({ ...c, tone: g.tone })))
  // What the screen's table shows: the columns left on, and each group over those of its own.
  const shownCols = cols.filter((c) => isShown(c.key))
  const shownGroups = REGISTER_GROUPS.map((g) => ({ ...g, span: g.cols.filter((c) => isShown(c.key)).length })).filter((g) => g.span > 0)
  // The Production Record's columns on: the Grand Total's label sits across them.
  const recordSpan = REGISTER_GROUPS[0].cols.filter((c) => isShown(c.key)).length
  // Held still while the rest scroll (owner, 19 Dec 2026): Sr. (its arrow opens a style) and Style Code at
  // the left, Total Actual Cost and Cost per Pc at the right. All but Cost per Pc are locked on.
  const costShown = isShown('costPerPc')
  const freezeOf = (key: string) =>
    key === 'sr' ? 'l1' : key === 'styleCode' ? 'l2' : key === 'costPerPc' ? 'r1' : key === 'actual' ? (costShown ? 'r2' : 'r1e') : undefined
  const freezeAt = (key: string) => (freezeOf(key) ? toneVar(cols.find((c) => c.key === key)?.tone ?? 'slate') : undefined)

  // Where the second held column at each side sits: past the first column's width, before the last one's.
  const tableRef = useRef<HTMLTableElement>(null)
  const hasRows = rows.length > 0
  useEffect(() => {
    const t = tableRef.current
    if (!t) return
    const heads = () => t.querySelectorAll<HTMLElement>(':scope > thead > tr:last-child > th')
    const place = () => {
      const ths = heads()
      if (!ths.length) return
      // Exact, not offsetWidth's whole pixels: rounded, a hairline of the scrolling columns showed between two held ones.
      t.style.setProperty('--freeze-l2', `${ths[0].getBoundingClientRect().width}px`)
      t.style.setProperty('--freeze-r2', `${ths[ths.length - 1].getBoundingClientRect().width}px`)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(t)
    const ths = heads()
    if (ths.length) {
      watch.observe(ths[0])
      watch.observe(ths[ths.length - 1])
    }
    return () => watch.disconnect()
  }, [hasRows, visibleCols])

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

  /**
   * Excel: the sample's design, every style (or every MO) on one sheet. CSV:
   * the same rows, for another system. Style-wise is built here from the
   * same rolled-up rows the screen shows; MO-wise (detail) is the full
   * register, unrolled.
   */
  const exportList = async (format: ExportFormat, view: 'style' | 'mo') => {
    setError(null)
    setMessage(null)
    try {
      if (format === 'xlsx') {
        setMessage(describeReport(await downloadReport('style-costing', 'xlsx', { ...params, view })))
        return
      }
      if (view === 'style') {
        await downloadRows({
          rows: styleRows,
          name: picked ? `style-costing-${picked.code}` : 'style-costing',
          format,
          columns: cols.map((c) => ({
            header: c.head,
            value: (s: StyleCostingStyle<RegisterRow>) => {
              if (c.key === 'date') return s.dateFrom === s.dateTo ? new Date(s.dateFrom) : stylePeriod(s.dateFrom, s.dateTo)
              const v = s[c.key as keyof StyleCostingStyle<RegisterRow>]
              return v == null ? '' : (v as string | number)
            },
          })),
        })
        return
      }
      await downloadRows({
        rows,
        name: picked ? `style-costing-${picked.code}-detail` : 'style-costing-detail',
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

  /** The PDF: the same table, as filtered, on an A3 sheet on its side — one row per style or the full MO detail. */
  const openPrint = (view: 'style' | 'mo') => {
    const p = new URLSearchParams(params)
    p.set('view', view)
    window.open(`/print/style-costing?${p.toString()}`, '_blank', 'noopener')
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
          <p className="page-subtitle">Master style-wise production costing: one row per style, its MOs underneath — material, labour, job work, overhead, losses and the total actual cost.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className="btn-ghost" onClick={() => setShowHelp(true)} title="How the report is worked out">
            <HelpCircle size={15} />
            <span className="hidden sm:inline">How it&rsquo;s calculated</span>
          </button>
          <ColumnsButton columns={TOGGLEABLE_COLS} visible={visibleCols} onToggle={toggleColumn} onReset={resetColumns} disabled={!data} />
          {mayExport && data && <StyleExportMenu onExport={exportList} onPdf={openPrint} disabled={loading} label={picked ? `Export ${picked.code}` : 'Export'} />}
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
            {/* Type a part of it: the orders that match drop down, with their customer (28 Dec 2026, the owner). */}
            <span className="relative block">
              <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
              <SuggestInput className="form-input h-9 w-full pl-8" placeholder="SO no." value={soQuery} onValueChange={setSoQuery} suggestions={numbers.sos} aria-label="SO number" />
            </span>
          </label>
          <label className="block w-full sm:w-auto sm:flex-[1_1_6.5rem]">
            <span className="form-label">MO No.</span>
            <span className="relative block">
              <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
              <SuggestInput className="form-input h-9 w-full pl-8" placeholder="MO no." value={moQuery} onValueChange={setMoQuery} suggestions={numbers.mos} aria-label="MO number" />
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
            {styleRows.length > 0 && (
              <button
                type="button"
                className="text-primary text-xs hover:underline"
                onClick={() => setExpanded(expanded.size === styleRows.length ? new Set() : new Set(styleRows.map((s) => s.styleId)))}
              >
                {expanded.size === styleRows.length ? 'Collapse all' : 'Expand all'}
              </button>
            )}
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
              <table ref={tableRef} className="data-table table-compact table-totals freeze-cols w-max min-w-full text-xs [&>thead>tr>th]:normal-case [&>thead>tr>th]:tracking-normal">
                <thead>
                  {/* The six column groups, each over its columns; the first's part over the held columns held with them. */}
                  <tr>
                    {shownGroups.map((g, gi) => {
                      const cls = `${TONE[g.tone]} text-foreground text-center text-xs font-semibold`
                      if (gi === 0)
                        return (
                          <Fragment key={g.label}>
                            <th colSpan={2} data-freeze="l1e" style={toneVar(g.tone)} className={cls} />
                            <th colSpan={g.span - 2} className={cls}>
                              {g.label}
                            </th>
                          </Fragment>
                        )
                      const held = g.cols.some((c) => c.key === 'actual')
                      return (
                        <th key={g.label} colSpan={g.span} data-freeze={held ? 'r1e' : undefined} style={held ? toneVar(g.tone) : undefined} className={cls}>
                          {g.label}
                        </th>
                      )
                    })}
                  </tr>
                  <tr>
                    {shownCols.map((c) => (
                      <th
                        key={c.key}
                        data-freeze={freezeOf(c.key)}
                        style={freezeAt(c.key)}
                        className={`${TONE[c.tone]} text-foreground max-w-[110px] whitespace-normal align-bottom ${c.kind === 'text' ? '' : 'text-right'}`}
                      >
                        {c.head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {styleRows.map((s) => {
                    const isOpen = expanded.has(s.styleId)
                    const colours = isOpen ? colourRows(s.mos) : []
                    const many = colours.length > TOP_COLOURS
                    const showAll = allColours.has(s.styleId)
                    const shownColours = many && !showAll ? colours.slice(0, TOP_COLOURS) : colours
                    return (
                      <Fragment key={s.styleId}>
                        <tr className="bg-secondary/50 font-medium" style={{ '--row-tint': 'hsl(var(--secondary) / 0.5)' } as React.CSSProperties}>
                          {shownCols.map((c) => {
                            switch (c.key) {
                              case 'sr':
                                return (
                                  <td key={c.key} data-freeze="l1" className="text-right tabular-nums">
                                    <button
                                      type="button"
                                      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                                      onClick={() => toggleExpand(s.styleId)}
                                      title={isOpen ? "Hide this style's MOs" : "Show this style's MOs"}
                                      aria-label={isOpen ? "Hide this style's MOs" : "Show this style's MOs"}
                                      aria-expanded={isOpen}
                                    >
                                      {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                      {s.sr}
                                    </button>
                                  </td>
                                )
                              case 'styleCode':
                                return (
                                  <td key={c.key} data-freeze="l2" className="whitespace-nowrap font-mono">
                                    {styleId ? (
                                      s.styleCode
                                    ) : (
                                      <button type="button" className="text-primary hover:underline" onClick={() => setStyleId(s.styleId)} title="Show and export this style only">
                                        {s.styleCode}
                                      </button>
                                    )}
                                  </td>
                                )
                              case 'soNumber':
                                return (
                                  <td key={c.key} className="whitespace-nowrap">
                                    {s.soNumber}
                                  </td>
                                )
                              case 'moNumber':
                                return (
                                  <td key={c.key} className="whitespace-nowrap font-semibold">
                                    {s.moNumber}
                                  </td>
                                )
                              case 'date':
                                return (
                                  <td key={c.key} className="whitespace-nowrap">
                                    {stylePeriod(s.dateFrom, s.dateTo)}
                                  </td>
                                )
                              default:
                                return commonCell(c, s, freezeOf(c.key))
                            }
                          })}
                        </tr>
                        {isOpen &&
                          shownColours.map((g) => (
                            <tr key={g.colours} className="text-muted-foreground">
                              {shownCols.map((c) => {
                                switch (c.key) {
                                  case 'sr':
                                    // The cell solid (it is held still), only its dash hidden.
                                    return (
                                      <td key={c.key} data-freeze="l1" className="text-right text-[11px]">
                                        <span className="opacity-0">—</span>
                                      </td>
                                    )
                                  case 'styleCode':
                                    // The colour's own item code (SKU) under the style's code; the style's code where it has none.
                                    return (
                                      <td key={c.key} data-freeze="l2" className="whitespace-nowrap pl-5 font-mono text-[11px]" title={g.itemCode ? `Item code of ${g.colours}` : 'No item in this colour yet'}>
                                        {g.itemCode ? <span className="text-foreground">{g.itemCode}</span> : <span className="text-muted-foreground">{g.styleCode}</span>}
                                      </td>
                                    )
                                  case 'soNumber':
                                    return (
                                      <td key={c.key} className="whitespace-nowrap">
                                        {g.soNumber}
                                      </td>
                                    )
                                  case 'moNumber':
                                    return (
                                      <td key={c.key} className="text-foreground whitespace-nowrap font-semibold">
                                        {g.moNumber}
                                      </td>
                                    )
                                  case 'date':
                                    return (
                                      <td key={c.key} className="whitespace-nowrap">
                                        {stylePeriod(g.dateFrom, g.dateTo)}
                                      </td>
                                    )
                                  default:
                                    return commonCell(c, g, freezeOf(c.key))
                                }
                              })}
                            </tr>
                          ))}
                        {/* A style in many colours: the first few, most pieces made first, and the rest a click away. */}
                        {isOpen && many && (
                          <tr className="text-muted-foreground">
                            <td colSpan={shownCols.length} className="py-1.5">
                              <div className="sticky left-0 inline-flex items-center gap-3 px-3 text-xs">
                                <span>
                                  {showAll ? `All ${colours.length} colours` : `${TOP_COLOURS} of ${colours.length} colours shown`}, most pieces made first
                                </span>
                                <button type="button" className="text-primary font-semibold hover:underline" onClick={() => toggleAllColours(s.styleId)}>
                                  {showAll ? `Show top ${TOP_COLOURS} only` : `Show all ${colours.length} colours`}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary font-semibold">
                    {/* Sr. and Style Code are always on, so the label has its two places and the count the rest. */}
                    <td data-freeze="l1" />
                    <td data-freeze="l2" className="whitespace-nowrap">
                      Grand Total
                    </td>
                    <td colSpan={recordSpan - 2} className="whitespace-nowrap">
                      {styleRows.length} style{styleRows.length === 1 ? '' : 's'} · {rows.length} MO{rows.length === 1 ? '' : 's'}
                    </td>
                    {shownCols.slice(recordSpan).map((c) => (
                      <td key={c.key} data-freeze={freezeOf(c.key)} className="whitespace-nowrap text-right tabular-nums">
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
