'use client'

import { use, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowLeft, FileText, LayoutDashboard, Printer, RefreshCw } from 'lucide-react'
import { api, ApiError, masterResource } from '@/lib/api'
import { ExportButton } from '@/components/tables/ExportButton'
import { ReportDashboard, type Analysis, type Tone } from '@/components/reports/Dashboard'
import { SummaryTable } from '@/components/reports/SummaryTable'
import { MODULE_WORDS, moduleReportsHref } from '@/components/reports/modules'
import { FilterBar, type Filter, type FilterOption } from '@/components/reports/FilterBar'
import { RegisterSheet, type RegisterData } from '@/components/reports/RegisterSheet'
import { describeReport, downloadReport, openRegisterPrint } from '@/lib/reportDownload'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'

interface Column {
  key: string
  label: string
  type: string
  unit?: string
  /** For `badge`: the word to print, and what it means. */
  badges?: Record<string, string>
  badgeTones?: Record<string, Tone>
}

/** One tab of a report that has several, with its own filters. */
interface Section {
  key: string
  label: string
  description: string
  filters: Filter[]
}

interface RunResult {
  report: {
    id: string
    /** What prints: the report's name and, for a tab, the tab's. */
    title: string
    /** The report's own name, heading the page above its tabs. */
    reportTitle?: string
    description: string
    section?: { key: string; label: string; description: string } | null
  }
  periodLabel: string
  appliedFilters: RegisterData['appliedFilters']
  /** The KPI Summary tab. Absent on a report that has none. */
  analysis?: Analysis
  rowCount: number
  totalRows: number
  truncated: boolean
  columns: Column[]
  /** Every row the query returned: the register, and the KPI tab's totals by group. */
  rows: Array<Record<string, unknown>>
  register: RegisterData['register']
}

export default function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const search = useSearchParams()

  const [filters, setFilters] = useState<Filter[]>([])
  /** The report's tabs, for one made of several (30 Nov 2026); empty for the rest. */
  const [sections, setSections] = useState<Section[]>([])
  /*
   * Seeded from the address, so a link to a filtered report — the way back
   * from its printed page, or a refresh — opens on the same question rather
   * than on everything on record.
   */
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      [...search.entries()].filter(([k, v]) => v && k !== 'print' && k !== 'tab')
    )
  )
  /** What the result on screen was actually built from, so the bar can say
      when the two have drifted apart. */
  const [ranWith, setRanWith] = useState<Record<string, string>>({})
  const [result, setResult] = useState<RunResult | null>(null)
  const [options, setOptions] = useState<Record<string, FilterOption[]>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  /** The report's module, for the way back to that module's reports. */
  const [module, setModule] = useState<string | null>(null)
  /*
   * Which tab is showing. A report opens on its summary — the KPIs, what
   * needs attention and the totals — with the detailed report, the one the
   * PDF prints, on the tab beside it. `tab=report` in the address opens on
   * the detailed one, which is where the way back from the printed page goes.
   */
  // The full report first (the owner, 28 Nov 2026); `tab=summary` opens on the figures-only summary.
  const [view, setView] = useState<'summary' | 'report'>(() =>
    search.get('tab') === 'summary' ? 'summary' : 'report'
  )

  /** The address for these filters and this tab, so a refresh lands where it was. */
  const keepAddress = (asked: Record<string, string>, tab: 'summary' | 'report') => {
    const q = new URLSearchParams(asked)
    if (tab === 'summary') q.set('tab', 'summary')
    const qs = q.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
  }

  // The definition, for the filter bar. Fetched from the same registry the
  // server runs from, so a filter added there appears here with no change.
  useEffect(() => {
    void (async () => {
      try {
        const res = await api.get<{
          data: Array<{
            id: string
            module: string
            filters: Filter[]
            sections?: Section[]
          }>
          folded?: Record<string, { id: string; section?: string; params?: Record<string, string> }>
        }>('/reports')
        // An old report's link: on to the report and tab it became, with what it always showed.
        const moved = res.folded?.[id]
        if (moved) {
          const q = new URLSearchParams({ ...moved.params, ...Object.fromEntries(search.entries()) })
          if (moved.section && !q.get('section')) q.set('section', moved.section)
          // A fresh load, so the tab's filters start from the address and not from the old report's.
          window.location.replace(`/reports/${moved.id}?${q}`)
          return
        }
        const mine = res.data.find((r) => r.id === id)
        setModule(mine?.module ?? null)
        const tabs = mine?.sections ?? []
        setSections(tabs)
        const tab = tabs.find((s) => s.key === search.get('section')) ?? tabs[0]
        setFilters(tab?.filters ?? mine?.filters ?? [])

        const every = tabs.length ? tabs.flatMap((s) => s.filters) : (mine?.filters ?? [])
        const needed = [...new Set(every.map((f) => f.optionsFrom).filter(Boolean))]
        const loaded: Record<string, FilterOption[]> = {}
        await Promise.all(
          needed.map(async (resource) => {
            try {
              /*
               * Every item, not the first page: the list answers 200 a time,
               * and with one item per design and colour that is passed soon.
               * Each with its code, design and colour under the name, so the
               * three "Cotton Twill" items can be told apart and found by
               * their design number (27 Nov 2026).
               */
              if (resource === 'items') {
                // Parents too: "Item & its variants" picks one to bring all its colours and sizes.
                const items = await everyItem<{ id: string; code: string; name: string } & ShadeFields>({}, { parents: true })
                loaded.items = items
                  .map((i) => {
                    const shade = itemShade(i)
                    return { id: i.id, name: i.name, sub: [i.code, shade].filter(Boolean).join(' · '), shade }
                  })
                  .sort((a, b) => a.name.localeCompare(b.name) || a.sub.localeCompare(b.sub))
                return
              }
              // A style by its code and name, as the BOM and costing screens show it.
              if (resource === 'styles') {
                const list = await masterResource<{ id: string; code: string; name: string }>('styles').list({ limit: 500 })
                loaded.styles = list.data.map((s) => ({ id: s.id, name: `${s.code} — ${s.name}` })).sort((a, b) => a.name.localeCompare(b.name))
                return
              }
              // Brands are our own (a customer's brand holds no share of our stock).
              const list = await masterResource<{ id: string; name: string }>(
                resource as string
              ).list({ limit: 500, ...(resource === 'brands' ? { own: 'true' } : {}) })
              loaded[resource as string] = [...list.data].sort((a, b) =>
                a.name.localeCompare(b.name)
              )
            } catch {
              // The filter simply comes up empty; the report still runs.
            }
          })
        )
        setOptions(loaded)
      } catch {
        // The run below will report anything that matters.
      }
    })()
  }, [id])

  const run = useCallback(async (with_?: Record<string, string>) => {
    setLoading(true)
    setError(null)
    const asked = Object.fromEntries(
      Object.entries(with_ ?? values).filter(([, v]) => v)
    ) as Record<string, string>
    try {
      const res = await api.get<{ data: RunResult }>(
        `/reports/${id}/run?${new URLSearchParams(asked)}`
      )
      setResult(res.data)
      // Recorded on success only. Marking the bar clean before the server has
      // answered means a failed run leaves the screen showing the previous
      // period's figures under the new period's filters.
      setRanWith(asked)
      // And into the address, so a refresh asks the same question again.
      keepAddress(asked, view)
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?'
      )
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keepAddress is redrawn each render
  }, [id, values, view])

  const showTab = (tab: 'summary' | 'report') => {
    setView(tab)
    keepAddress(ranWith, tab)
  }

  /*
   * Another tab of the same report: its own filters, keeping the choices the
   * two tabs share — the store, the category, the period — and run at once,
   * so the figures on screen are always the tab's.
   */
  const currentSection = values.section ?? sections[0]?.key
  const openSection = (key: string) => {
    const tab = sections.find((s) => s.key === key)
    if (!tab || key === currentSection) return
    const keys = new Set(tab.filters.map((f) => f.key))
    const next: Record<string, string> = { section: key }
    for (const [k, v] of Object.entries(values)) if (v && keys.has(k)) next[k] = v
    // A tab on one day and a tab over a period: the day is the period's last.
    if (values.asOn && keys.has('to') && !keys.has('asOn')) next.to = values.asOn
    if (values.to && keys.has('asOn') && !keys.has('to')) next.asOn = values.to
    setFilters(tab.filters)
    setValues(next)
    setResult(null)
    void run(next)
  }

  // Runs once on arrival with no filters, so the screen is never empty.
  useEffect(() => {
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const applied = useMemo(
    () => Object.fromEntries(Object.entries(values).filter(([, v]) => v)) as Record<string, string>,
    [values]
  )

  const exportFile = async (format: 'xlsx' | 'csv') => {
    setError(null)
    try {
      setMessage(describeReport(await downloadReport(id, format, applied)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The report could not be built.')
    }
  }

  // The printed report is the one on screen, so it prints what was last run
  // — not filters typed since and not yet run.
  const printRegister = () => openRegisterPrint(id, ranWith)
  const hasSummary = Boolean(result?.analysis)

  return (
    <div className="space-y-5">
      <div className="page-header flex-wrap gap-3">
        <div className="min-w-0">
          <Link
            href={module ? moduleReportsHref(module) : '/reports'}
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
          >
            <ArrowLeft size={13} /> {module ? `${MODULE_WORDS[module] ?? module} reports` : 'All reports'}
          </Link>
          <h1 className="page-title mt-1">{result?.report.reportTitle ?? result?.report.title ?? 'Report'}</h1>
          {result && !sections.length && <p className="page-subtitle hidden sm:block">{result.report.description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-ghost" onClick={() => void run()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <button
            className="btn-ghost"
            onClick={printRegister}
            disabled={loading || !result}
            title="Print, or save as PDF"
          >
            <Printer size={15} />
            <span className="hidden sm:inline">Print</span>
          </button>
          <ExportButton
            onExport={exportFile}
            onPdf={printRegister}
            disabled={loading || !result}
          />
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <p className="text-sm text-emerald-400">{message}</p>
        </div>
      )}

      {/* A report made of tabs: one per side of its subject, each its own register. */}
      {sections.length > 1 && (
        <div className="space-y-2">
          <div className="border-border overflow-x-auto border-b" role="tablist" aria-label="Parts of this report">
            <div className="flex min-w-max gap-1">
              {sections.map((s) => {
                const on = s.key === currentSection
                return (
                  <button
                    key={s.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    disabled={loading && !on}
                    onClick={() => openSection(s.key)}
                    className={`-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors ${
                      on
                        ? 'border-primary text-foreground font-medium'
                        : 'text-muted-foreground hover:text-foreground border-transparent'
                    }`}
                  >
                    {s.label}
                  </button>
                )
              })}
            </div>
          </div>
          <p className="text-muted-foreground text-sm">
            {sections.find((s) => s.key === currentSection)?.description}
          </p>
        </div>
      )}

      {filters.length > 0 && (
        <FilterBar
          filters={filters}
          values={values}
          applied={ranWith}
          options={options}
          onChange={setValues}
          onRun={() => void run()}
          loading={loading}
        />
      )}

      {loading && !result ? (
        <p className="text-muted-foreground text-sm">Running...</p>
      ) : result ? (
        <>
          {hasSummary && (
            <div className="border-border bg-secondary inline-flex rounded-lg border p-1" role="tablist">
              {(
                [
                  { key: 'report', label: 'Full Report', icon: FileText },
                  { key: 'summary', label: 'Summary', icon: LayoutDashboard },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={view === t.key}
                  onClick={() => showTab(t.key)}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                    view === t.key
                      ? 'bg-card text-foreground font-medium shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <t.icon size={15} /> {t.label}
                </button>
              ))}
            </div>
          )}

          {view === 'summary' && result.analysis ? (
            <>
              <p className="text-muted-foreground text-xs">
                {result.periodLabel} · {result.rowCount.toLocaleString('en-IN')}{' '}
                {result.rowCount === 1 ? 'row' : 'rows'}
                {result.truncated && (
                  <span className="text-amber-400">
                    {' '}
                    of {result.totalRows.toLocaleString('en-IN')} — the export will be marked PARTIAL
                  </span>
                )}
              </p>

              {/* Figures only: the KPI cards, one table of totals under them,
                then what needs attention. No charts. */}
              <ReportDashboard analysis={result.analysis}>
                <SummaryTable grids={result.register.summary} />
              </ReportDashboard>
            </>
          ) : (
            // The detailed report: the sheet the PDF prints and the workbook holds.
            <RegisterSheet data={result as RegisterData} mode="screen" />
          )}
        </>
      ) : null}
    </div>
  )
}
