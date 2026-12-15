'use client'

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import type { SummaryGrid } from './SummaryTable'

/**
 * A report printed as a register — the accounts team's ledger page.
 *
 * One component for the screen and for the paper, so what somebody reads at
 * their desk is what comes out of the printer and what lands in the PDF: the
 * letterhead, the period, one header row repeated on every page, each bill's
 * lines with its figures once on its first line, a total under every month
 * and the grand total at the foot.
 *
 * It adds nothing up itself. Every total is the server's, the same figures
 * the workbook prints, so the PDF and the spreadsheet cannot disagree.
 */

export interface RegisterColumnDef {
  key: string
  label: string
  type: string
  unit?: string
  unitKey?: string
  badges?: Record<string, string>
  total?: 'sum' | 'none'
  /** The row field holding where this cell's document opens: its printed copy. */
  link?: string
}

export interface RegisterPrintColumn {
  key: string
  sub?: string[]
  label?: string
  subLabel?: string
  /** A peer figure printed under this one at full size: SGST under CGST. */
  under?: string
  underLabel?: string
  /** A name that may wrap. Everything else stays on one line. */
  wrap?: boolean
  /** A party's or an item's name, given room for a few words before it wraps. */
  wide?: boolean
  /** Free text — a narration, a breakdown — given room for a line of words. */
  long?: boolean
}

export interface RegisterSpec {
  /** Empty when every row stands alone. */
  documentKey: string
  noun: { one: string; many: string }
  lineKeys: string[]
  print: RegisterPrintColumn[]
  noteKey?: string
  void?: { key: string; value: string; word: string }
  /** Empty when the register has no month totals. */
  monthKey: string
}

export interface RegisterTotal {
  label: string
  documents: number
  voided: number
  count: string
  sums: Record<string, number>
  byUnit: Record<string, Array<{ unit: string; value: number }>>
  lastRow: number
}

export interface RegisterData {
  report: { id: string; title: string; description: string; section?: { key: string } | null }
  periodLabel: string
  appliedFilters: Array<{ label: string; value: string }>
  rowCount: number
  totalRows: number
  truncated: boolean
  columns: RegisterColumnDef[]
  rows: Array<Record<string, unknown>>
  register: {
    spec: RegisterSpec
    totals: { months: RegisterTotal[]; grand: RegisterTotal }
    /** The Summary tab's tables, worked out on the server. */
    summary: SummaryGrid[]
    letterhead: { name: string; lines: string[] }
    generatedAt: string
    generatedBy: string | null
  }
}

const NUMERIC = new Set(['money', 'qty', 'integer', 'percent'])

/*
 * Dates are read in India's time, as the server subtotals them — a bill
 * saved after midnight is the next day's bill on screen as well as in the
 * month it is totalled under.
 */
const DAY = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
})

const STAMP = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
})

export const stampOf = (iso: string) => STAMP.format(new Date(iso))

const money = (n: number) =>
  n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const qty = (n: number) =>
  n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })

/**
 * One value as the register prints it.
 *
 * A nought in a money column prints as a dash, the way the old register did:
 * a bill from another state has no CGST, and a column of "0.00" down the page
 * is figures for the eye to read that say nothing.
 */
function text(
  c: RegisterColumnDef | undefined,
  row: Record<string, unknown>,
  v: unknown,
  printed?: Set<string>
): string {
  if (!c || v == null || v === '') return ''
  switch (c.type) {
    case 'date': {
      const d = new Date(String(v))
      return Number.isNaN(d.getTime()) ? '' : DAY.format(d)
    }
    case 'money': {
      const n = Number(v)
      if (!Number.isFinite(n)) return ''
      if (n === 0) return '–'
      return n < 0 ? `−${money(-n)}` : money(n)
    }
    case 'qty': {
      const n = Number(v)
      // In the figure, unless the register prints a Unit column beside it.
      const unit = c.unitKey
        ? printed?.has(c.unitKey)
          ? ''
          : String(row[c.unitKey] ?? '')
        : (c.unit ?? '')
      return `${qty(n)}${unit ? ` ${unit}` : ''}`
    }
    case 'percent':
      return `${Number((Number(v) * 100).toFixed(2))}%`
    case 'integer':
      return Number(v).toLocaleString('en-IN')
    case 'badge':
      return c.badges?.[String(v)] ?? String(v)
    default:
      return String(v)
  }
}

/** A total's figure for one column: a sum, or each unit of a quantity on its own line. */
function totalCell(c: RegisterColumnDef | undefined, t: RegisterTotal) {
  if (!c || c.total !== 'sum') return null
  if (c.type === 'qty' && c.unitKey) {
    const units = t.byUnit[c.key] ?? []
    return units.map((u) => (
      <div key={u.unit}>
        {qty(u.value)} {u.unit}
      </div>
    ))
  }
  const v = t.sums[c.key]
  return v == null ? null : text(c, {}, v)
}

/**
 * The paper a register prints on, and the size it is set in, by how many
 * columns it has.
 *
 * Nine columns sit on a portrait page in a size anybody can read; eighteen
 * need a landscape page and small type. One size for every report would set
 * the short ones in the small type the long ones need.
 */
export function paperFor(columns: number): {
  sheet: 'A4' | 'A3'
  landscape: boolean
  size: string
  sub: string
  pad: string
} {
  if (columns <= 9) return { sheet: 'A4', landscape: false, size: '8.2pt', sub: '7.1pt', pad: '2.2pt 3.2pt' }
  if (columns <= 10) return { sheet: 'A4', landscape: true, size: '8pt', sub: '6.9pt', pad: '2.2pt 3.4pt' }
  if (columns <= 13) return { sheet: 'A4', landscape: true, size: '7.3pt', sub: '6.3pt', pad: '2pt 2.6pt' }
  if (columns <= 16) return { sheet: 'A4', landscape: true, size: '6.7pt', sub: '5.9pt', pad: '1.7pt 2pt' }
  if (columns <= 21) return { sheet: 'A4', landscape: true, size: '6.2pt', sub: '5.5pt', pad: '1.5pt 1.4pt' }
  // Every field in a column of its own (14 Dec 2026): past what an A4 holds legibly, an A3 sheet.
  if (columns <= 30) return { sheet: 'A3', landscape: true, size: '6.6pt', sub: '5.8pt', pad: '1.6pt 1.8pt' }
  return { sheet: 'A3', landscape: true, size: '6.2pt', sub: '5.5pt', pad: '1.5pt 1.4pt' }
}

/**
 * The columns with nothing in them on any row, left off the paper (14 Dec 2026): with every field in a
 * column of its own a register runs to forty columns, and a printed column of blanks only takes room
 * from the ones that say something. The screen keeps them; the sheet names them under its title.
 */
export function blankColumns(print: RegisterPrintColumn[], rows: Array<Record<string, unknown>>): string[] {
  if (!rows.length) return []
  const empty = (v: unknown) => v == null || v === ''
  return print
    .filter((p) => [p.key, p.under ?? '', ...(p.sub ?? [])].filter(Boolean).every((k) => rows.every((r) => empty(r[k]))))
    .map((p) => p.key)
}

/*
 * Which columns a person has put away, per report and tab, on this computer
 * (30 Nov 2026) — as the Goods Receipts list keeps its own. The printed page
 * reads the same choice, so the PDF is the register on the screen; the Excel
 * workbook always carries every column.
 */
export const columnsKey = (report: RegisterData['report']) =>
  `ld-report-columns:${report.id}${report.section?.key ? `:${report.section.key}` : ''}`

export function readHiddenColumns(key: string): string[] {
  try {
    const saved = window.localStorage.getItem(key)
    const list: unknown = saved ? JSON.parse(saved) : []
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

/** The columns that print, less those put away; never none. */
export function shownColumns(spec: RegisterSpec, hidden: string[]): RegisterPrintColumn[] {
  const shown = spec.print.filter((p) => !hidden.includes(p.key))
  return shown.length ? shown : spec.print
}

/** A screen of a long register: a hundred bills, never one cut in two. */
const PAGE = 100

type Doc = { start: number; rows: Array<Record<string, unknown>> }

export function RegisterSheet({ data, mode }: { data: RegisterData; mode: 'screen' | 'print' }) {
  const { register, columns, rows } = data
  const { spec, totals, letterhead } = register
  const byKey = new Map(columns.map((c) => [c.key, c]))
  const lineKeys = new Set(spec.lineKeys)
  const screen = mode === 'screen'

  const storeKey = columnsKey(data.report)
  const [hidden, setHidden] = useState<string[]>([])
  // Read after the page is drawn, never during it: the server has no storage.
  useEffect(() => setHidden(readHiddenColumns(storeKey)), [storeKey])
  const keepHidden = (next: string[]) => {
    setHidden(next)
    try {
      if (next.length) window.localStorage.setItem(storeKey, JSON.stringify(next))
      else window.localStorage.removeItem(storeKey)
    } catch {
      // Storage refused (a private window): the choice lasts until the page closes.
    }
  }

  /*
   * Sorted by a heading, on screen. A bill's lines stay together and the
   * bills are ordered by the bill's figure — its total for a line figure,
   * its own for a bill's. Month totals only make sense in date order, so
   * they wait until the sort is cleared; the grand total is the same either way.
   */
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null)
  const [page, setPage] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setPage(0)
    setSort((s) => (s && byKey.has(s.key) ? s : null))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new run is a new register
  }, [rows])

  const shownAll = shownColumns(spec, hidden)
  const leftOff = mode === 'print' ? blankColumns(shownAll, rows) : []
  const print = leftOff.length ? shownAll.filter((p) => !leftOff.includes(p.key)) : shownAll
  // Every key that prints somewhere, so a figure knows whether its unit has
  // a column of its own.
  const printed = new Set(print.flatMap((p) => [p.key, p.under ?? '', ...(p.sub ?? [])]))
  const paper = paperFor(print.length)

  /*
   * On paper, a register wider than its sheet is set smaller until every column fits, never cut off at
   * the page's edge (14 Dec 2026: with every field in a column of its own, forty columns cross an A3).
   * Down to 4.6pt; past that the print page says to put some columns away, and prints what fits.
   */
  const sheetRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<{ size: string; sub: string; pad: string; zoom: number | null } | null>(null)
  const rowCount = rows.length
  useLayoutEffect(() => {
    if (mode !== 'print') return
    const el = sheetRef.current
    const table = el?.querySelector<HTMLTableElement>('table.reg-table')
    if (!el || !table) return
    const set = (size: number, sub: number, pad: string) => {
      el.style.setProperty('--reg-size', `${size}pt`)
      el.style.setProperty('--reg-sub', `${sub}pt`)
      el.style.setProperty('--reg-pad', pad)
    }
    const fits = () => table.scrollWidth <= el.clientWidth + 1
    table.style.zoom = ''
    let size = parseFloat(paper.size)
    set(size, parseFloat(paper.sub), paper.pad)
    if (fits()) {
      setFit(null)
      return
    }
    while (!fits() && size > 4.6) {
      size = Math.round((size - 0.2) * 10) / 10
      set(size, Math.round(size * 0.9 * 10) / 10, '1.2pt 1.1pt')
    }
    // Still wider than the sheet in the smallest type: the whole table scaled to the sheet's width.
    const zoom = fits() ? null : Math.floor((el.clientWidth / table.scrollWidth) * 1000) / 1000
    if (zoom) table.style.zoom = String(zoom)
    setFit({ size: `${size}pt`, sub: `${Math.round(size * 0.9 * 10) / 10}pt`, pad: '1.2pt 1.1pt', zoom })
  }, [mode, paper.size, paper.sub, paper.pad, print.length, rowCount])

  // The label of a total runs across every column up to the first figure it
  // totals, so the figures sit under their own headings.
  const firstFigure = print.findIndex((p) => byKey.get(p.key)?.total === 'sum')
  const labelSpan = firstFigure > 0 ? firstFigure : 1

  // A bill's lines, kept together so the page never breaks inside one.
  // Without a document key every row stands alone.
  const documents = useMemo(() => {
    const out: Doc[] = []
    rows.forEach((r, i) => {
      const last = out[out.length - 1]
      if (spec.documentKey && last && last.rows[0][spec.documentKey] === r[spec.documentKey]) {
        last.rows.push(r)
      } else out.push({ start: i, rows: [r] })
    })
    return out
  }, [rows, spec.documentKey])

  const sortedBy = sort && byKey.has(sort.key) ? sort : null
  const ordered = useMemo(() => {
    if (!sortedBy) return documents
    const c = byKey.get(sortedBy.key)
    const perLine = !spec.documentKey || lineKeys.has(sortedBy.key)
    const valueOf = (d: Doc): number | string | null => {
      const vals = perLine ? d.rows.map((r) => r[sortedBy.key]) : [d.rows[0][sortedBy.key]]
      if (NUMERIC.has(c?.type ?? '')) {
        const nums = vals.filter((v) => v != null && v !== '').map(Number).filter(Number.isFinite)
        return nums.length ? nums.reduce((t, n) => t + n, 0) : null
      }
      if (c?.type === 'date') {
        const t = new Date(String(vals[0] ?? '')).getTime()
        return Number.isNaN(t) ? null : t
      }
      const raw = String(vals[0] ?? '').trim()
      return raw ? (c?.type === 'badge' ? (c.badges?.[raw] ?? raw) : raw).toLowerCase() : null
    }
    const keyed = documents.map((d) => ({ d, v: valueOf(d) }))
    // Blanks always last, whichever way round.
    keyed.sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? a.d.start - b.d.start : a.v === null ? 1 : -1
      const diff = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), 'en-IN', { numeric: true })
      return diff === 0 ? a.d.start - b.d.start : diff * sortedBy.dir
    })
    return keyed.map((k) => k.d)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- byKey and lineKeys follow `columns` and `spec`
  }, [documents, sortedBy?.key, sortedBy?.dir, columns, spec])

  const pages = screen ? Math.max(1, Math.ceil(ordered.length / PAGE)) : 1
  const at = Math.min(page, pages - 1)
  const shownDocs = screen ? ordered.slice(at * PAGE, at * PAGE + PAGE) : ordered
  // Month totals follow date order; sorted another way they would total nothing in particular.
  const monthEnding = new Map(sortedBy ? [] : totals.months.map((m) => [m.lastRow, m]))

  /** Biggest first for a figure, A to Z for words and dates; a third press clears it. */
  const sortBy = (key: string) => {
    const numeric = NUMERIC.has(byKey.get(key)?.type ?? '')
    const first: 1 | -1 = numeric ? -1 : 1
    setSort((s) => (s?.key !== key ? { key, dir: first } : s.dir === first ? { key, dir: (first * -1) as 1 | -1 } : null))
    setPage(0)
  }
  const turnTo = (p: number) => {
    setPage(p)
    // The new page from its first line, with its headings in sight.
    scrollRef.current?.scrollTo({ top: 0 })
    scrollRef.current?.closest('.reg')?.scrollIntoView({ block: 'nearest' })
  }
  /** Where a cell's document opens, on screen: its printed copy. */
  const linkOf = (c: RegisterColumnDef | undefined, r: Record<string, unknown>) => {
    if (!screen || !c?.link) return null
    const href = r[c.link]
    return typeof href === 'string' && href.startsWith('/') ? href : null
  }

  const filters = data.appliedFilters
    .filter((f) => f.label !== 'From' && f.label !== 'To')
    .map((f) => `${f.label}: ${f.value}`)
    .join('   ·   ')

  const totalRow = (t: RegisterTotal, kind: 'month' | 'grand') => (
    <tr className={`reg-total reg-${kind}`}>
      <td colSpan={labelSpan}>
        {kind === 'grand' ? (pages > 1 ? 'Grand total, every page' : 'Grand total') : `Total for ${t.label}`}
        <span className="reg-count"> · {t.count}</span>
      </td>
      {print.slice(labelSpan).map((p) => (
        <td key={p.key} className={NUMERIC.has(byKey.get(p.key)?.type ?? '') ? 'num' : undefined}>
          {totalCell(byKey.get(p.key), t)}
          {p.under && <div>{totalCell(byKey.get(p.under), t)}</div>}
        </td>
      ))}
    </tr>
  )

  const pickable = spec.print.map((p) => ({ key: p.key, label: p.label ?? byKey.get(p.key)?.label ?? p.key }))
  const sortType = sortedBy ? (byKey.get(sortedBy.key)?.type ?? '') : ''
  const sortWords = sortedBy
    ? `${pickable.find((p) => p.key === sortedBy.key)?.label ?? ''}, ${
        NUMERIC.has(sortType)
          ? sortedBy.dir === -1 ? 'biggest first' : 'smallest first'
          : sortType === 'date'
            ? sortedBy.dir === 1 ? 'oldest first' : 'newest first'
            : sortedBy.dir === 1 ? 'A to Z' : 'Z to A'
      }`
    : ''
  const count = ordered.length
  const noun = count === 1 ? spec.noun.one : spec.noun.many

  const sheet = (
    <div
      ref={sheetRef}
      className={`reg reg-${mode}`}
      style={
        mode === 'print'
          ? ({
              '--reg-size': fit?.size ?? paper.size,
              '--reg-sub': fit?.sub ?? paper.sub,
              '--reg-pad': fit?.pad ?? paper.pad,
            } as React.CSSProperties)
          : undefined
      }
    >
      <style>{SHEET_CSS}</style>
      {fit?.zoom && (
        <p className="reg-fit-note">
          {print.length} columns are more than fit across the sheet, so the register is printed smaller to fit. For larger
          print, put away the columns you do not need with Columns on the report, then print again.
        </p>
      )}

      <header className="reg-head">
        {letterhead.name && <div className="reg-company">{letterhead.name}</div>}
        {letterhead.lines.map((l) => (
          <div key={l} className="reg-address">
            {l}
          </div>
        ))}
        <div className="reg-title">{data.report.title}</div>
        <div className="reg-period">Period: {data.periodLabel}</div>
        {filters && <div className="reg-filters">{filters}</div>}
        <div className="reg-meta">
          <span>
            Generated on {stampOf(register.generatedAt)}
            {register.generatedBy ? ` by ${register.generatedBy}` : ''}
          </span>
          <span>Amounts in ₹</span>
        </div>
        {leftOff.length > 0 && (
          <div className="reg-leftoff">
            Blank on every row, so left off this sheet: {leftOff.map((k) => byKey.get(k)?.label ?? k).join(', ')}.
          </div>
        )}
        {data.truncated && (
          <div className="reg-partial">
            Showing the first {data.rowCount.toLocaleString('en-IN')} of{' '}
            {data.totalRows.toLocaleString('en-IN')} rows. Narrow the period to see every row.
          </div>
        )}
      </header>

      <div className="reg-scroll" ref={scrollRef}>
        <table className="reg-table" style={mode === 'print' && fit?.zoom ? { zoom: fit.zoom } : undefined}>
          <thead>
            <tr>
              {print.map((p) => {
                const c = byKey.get(p.key)
                const label = p.label ?? c?.label ?? p.key
                const on = sortedBy?.key === p.key
                return (
                  <th
                    key={p.key}
                    className={NUMERIC.has(c?.type ?? '') ? 'num' : undefined}
                    aria-sort={on ? (sortedBy!.dir === 1 ? 'ascending' : 'descending') : undefined}
                  >
                    {screen ? (
                      <button type="button" className={`reg-sort${on ? ' on' : ''}`} onClick={() => sortBy(p.key)} title={`Sort by ${label}`}>
                        {label}
                        {on && (sortedBy!.dir === 1 ? <ArrowUp size={11} aria-hidden /> : <ArrowDown size={11} aria-hidden />)}
                      </button>
                    ) : (
                      label
                    )}
                    {p.underLabel && <span className="reg-under">{p.underLabel}</span>}
                    {p.subLabel && <span className="reg-sub">{p.subLabel}</span>}
                  </th>
                )
              })}
            </tr>
          </thead>

          {documents.length === 0 && (
            <tbody>
              <tr>
                <td colSpan={print.length} className="reg-empty">
                  No {spec.noun.many} match these filters.
                </td>
              </tr>
            </tbody>
          )}

          {shownDocs.map((d) => {
            const first = d.rows[0]
            const isVoid = spec.void != null && first[spec.void.key] === spec.void.value
            const note = spec.noteKey ? String(first[spec.noteKey] ?? '') : ''
            const end = d.start + d.rows.length - 1
            const month = monthEnding.get(end)
            return (
              <Fragment key={`${String(first[spec.documentKey])}-${d.start}`}>
                <tbody className={`reg-doc${isVoid ? ' reg-void' : ''}`}>
                  {d.rows.map((r, i) => (
                    <tr key={i} className={i === 0 ? 'reg-first' : 'reg-more'}>
                      {print.map((p) => {
                        const c = byKey.get(p.key)
                        // What belongs to the bill prints on its first line only.
                        const shown = i === 0 || lineKeys.has(p.key)
                        if (!shown) return <td key={p.key} />
                        const subs = (p.sub ?? [])
                          .map((k) => text(byKey.get(k), r, r[k], printed))
                          .filter(Boolean)
                        const cls = NUMERIC.has(c?.type ?? '')
                          ? 'num'
                          : p.wrap
                            ? `wrap${p.wide ? ' wide' : ''}${p.long ? ' long' : ''}`
                            : undefined
                        const shownText = text(c, r, r[p.key], printed)
                        const href = shownText ? linkOf(c, r) : null
                        return (
                          <td key={p.key} className={cls}>
                            {href ? (
                              <a href={href} target="_blank" rel="noopener noreferrer" className="reg-link" title={`Open ${shownText}`}>
                                {shownText}
                              </a>
                            ) : (
                              shownText
                            )}
                            {p.under && (
                              <span className="reg-under">
                                {text(byKey.get(p.under), r, r[p.under], printed)}
                              </span>
                            )}
                            {subs.map((s, j) => (
                              <span key={j} className="reg-sub">
                                {s}
                              </span>
                            ))}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                  {note && (
                    <tr className="reg-note">
                      <td />
                      <td colSpan={print.length - 1}>{note}</td>
                    </tr>
                  )}
                </tbody>
                {month && <tbody className="reg-sum">{totalRow(month, 'month')}</tbody>}
              </Fragment>
            )
          })}

          {documents.length > 0 && <tbody className="reg-sum">{totalRow(totals.grand, 'grand')}</tbody>}
        </table>
      </div>
    </div>
  )

  if (!screen) return sheet

  const visible = new Set(print.map((p) => p.key))
  return (
    <div className="space-y-2">
      {/* Above the sheet: how many, how it is sorted, and which columns show. */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">
          {count.toLocaleString('en-IN')} {noun}
          {pages > 1 && ` · ${PAGE} a page`} · {data.periodLabel} · Amounts in ₹
        </span>
        {sortedBy && (
          <span className="border-border text-foreground inline-flex items-center gap-1 rounded-md border px-2 py-0.5">
            Sorted by {sortWords}; month totals return with date order
            <button type="button" className="text-muted-foreground hover:text-foreground ml-0.5" onClick={() => setSort(null)} aria-label="Clear the sort" title="Clear the sort">
              <X size={12} />
            </button>
          </span>
        )}
        <span className="ml-auto">
          <ColumnsButton
            columns={pickable}
            visible={visible}
            onToggle={(key) => {
              const on = visible.has(key)
              // One column always stays: a register of nothing is no register.
              if (on && visible.size === 1) return
              keepHidden(on ? [...hidden, key] : hidden.filter((k) => k !== key))
            }}
            onReset={() => keepHidden([])}
          />
        </span>
      </div>

      {sheet}

      {pages > 1 && (
        <nav className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs" aria-label="Pages of this register">
          <span>
            Showing {(at * PAGE + 1).toLocaleString('en-IN')}–{Math.min(count, at * PAGE + PAGE).toLocaleString('en-IN')} of{' '}
            {count.toLocaleString('en-IN')} {spec.noun.many}. Print and Excel carry every one.
          </span>
          <span className="flex items-center gap-1">
            <button type="button" className="btn-ghost h-8 px-2" disabled={at === 0} onClick={() => turnTo(0)}>
              First
            </button>
            <button type="button" className="btn-ghost h-8 px-2" disabled={at === 0} onClick={() => turnTo(at - 1)} aria-label="Previous page">
              <ChevronLeft size={14} />
            </button>
            <span className="text-foreground px-1 tabular-nums">
              Page {at + 1} of {pages}
            </span>
            <button type="button" className="btn-ghost h-8 px-2" disabled={at >= pages - 1} onClick={() => turnTo(at + 1)} aria-label="Next page">
              <ChevronRight size={14} />
            </button>
            <button type="button" className="btn-ghost h-8 px-2" disabled={at >= pages - 1} onClick={() => turnTo(pages - 1)}>
              Last
            </button>
          </span>
        </nav>
      )}
    </div>
  )
}

/*
 * The sheet's own type, in the sheet's own colours.
 *
 * Paper is white and ink is black whichever theme the screen is in: this is a
 * document, and it has to look the same on a desk as it does on paper. On
 * screen it is set larger and scrolls inside its own frame, with the column
 * headings held at the top; on paper it is set small enough for nineteen
 * columns to cross a landscape A4.
 */
const SHEET_CSS = `
.reg {
  --reg-size: 11.5px;
  --reg-sub: 10px;
  --reg-pad: 4px 6px;
  background: #fff; color: #111;
  font-family: var(--font-inter), Inter, system-ui, sans-serif;
  font-size: var(--reg-size); line-height: 1.3;
}
.reg-screen {
  border-radius: 12px; padding: 8px 10px 8px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, .12), 0 0 0 1px rgba(15, 23, 42, .06);
}
/* Print sizes come from paperFor(), set on the element by column count. */
.reg-leftoff { margin-top: 3px; font-size: .85em; color: #000; text-align: left; }
.reg-fit-note { margin: 0 0 8px; padding: 6px 10px; border: 1.25pt solid #000; font-size: 12px; font-weight: 700; color: #000; }
@media print { .reg-fit-note { display: none; } }

.reg-head { text-align: center; margin-bottom: 10px; }
.reg-company { font-size: 1.6em; font-weight: 800; letter-spacing: .01em; }
.reg-address { font-size: .92em; color: #333; }
.reg-title {
  margin-top: 6px; padding: 3px 0; font-size: 1.25em; font-weight: 800; letter-spacing: .12em;
  text-transform: uppercase; border-top: 1px solid #111; border-bottom: 1px solid #111;
}
.reg-period { margin-top: 4px; font-weight: 600; }
.reg-filters { font-size: .92em; color: #333; }
.reg-meta {
  display: flex; justify-content: space-between; margin-top: 4px; font-size: .88em; color: #555;
}
.reg-partial { margin-top: 4px; font-weight: 700; color: #a11; }

/* On screen the page already says what it is and the count row says the period: the letterhead, title,
   filters and "Generated on" are for paper (15 Dec 2026, owner: no space or text wasted above the report).
   A warning that the rows were cut stays. */
.reg-screen .reg-head > :not(.reg-partial) { display: none; }
.reg-screen .reg-head { margin-bottom: 0; }
.reg-screen .reg-partial { margin: 0 0 6px; }
.reg-screen .reg-scroll { overflow: auto; max-height: calc(100vh - 175px); min-height: 160px; }
@media (max-width: 640px) { .reg-screen { padding: 14px 12px 10px; } }

.reg-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.reg-table th, .reg-table td {
  padding: var(--reg-pad); vertical-align: top; text-align: left; white-space: nowrap;
}
.reg-table .num { text-align: right; }
/* Words may take a second line; numbers, dates and codes never break. A
   name is given room for a few words first, and more of it on a screen,
   which can scroll sideways where paper cannot. */
.reg-table td.wrap { white-space: normal; min-width: 4.5em; }
.reg-table td.wide { min-width: 7.5em; }
.reg-screen .reg-table td.wrap { min-width: 6em; }
.reg-screen .reg-table td.wide { min-width: 10em; }
.reg-table td.long { min-width: 12em; }
.reg-screen .reg-table td.long { min-width: 18em; }
.reg-table th {
  font-weight: 700; font-size: .9em; text-transform: uppercase; vertical-align: bottom;
  border-top: 1px solid #111; border-bottom: 1px solid #111; background: #f1f3f5;
  /* A heading may take two lines, so a column is as wide as its figures
     rather than as wide as the words over them. */
  white-space: normal;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.reg-screen .reg-table thead th { position: sticky; top: 0; z-index: 1; }
.reg-sub { display: block; font-size: var(--reg-sub); font-weight: 400; color: #555; text-transform: none; letter-spacing: 0; }
.reg-table th .reg-sub { color: #444; white-space: nowrap; }
/* Ruled columns, as on a ledger page. Eighteen columns of figures with
   nothing between them run together, worst of all in the totals, where the
   widest figures sit side by side. */
.reg-table th + th, .reg-table td + td { border-left: .5px solid #dde1e6; }
.reg-note td + td { border-left: 0; }
.reg-under { display: block; }

/* One rule between bills, none between a bill's own lines. */
.reg-doc { break-inside: avoid; page-break-inside: avoid; }
.reg-doc tr.reg-first td { border-top: .6px solid #b8bec6; }
.reg-doc:first-of-type tr.reg-first td { border-top: 0; }
.reg-void td { color: #8a9099; }
.reg-note td { font-size: var(--reg-sub); font-style: italic; color: #444; padding-top: 0; white-space: normal; }

.reg-total td { font-weight: 700; border-top: 1px solid #111; background: #f6f7f9; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.reg-total .reg-count { font-weight: 400; color: #444; }
.reg-grand td { border-top: 1.4px solid #111; border-bottom: 3px double #111; background: #eceff2; }
.reg-sum { break-inside: avoid; page-break-inside: avoid; }
.reg-empty { text-align: center !important; color: #666; padding: 24px !important; }

.reg-total td:first-child { white-space: normal; }

/* On screen a heading sorts and a document number opens the document. */
.reg-sort {
  all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
  text-transform: inherit; font: inherit; color: inherit;
}
.reg-table th.num .reg-sort { flex-direction: row-reverse; }
.reg-sort:hover, .reg-sort.on { color: #0b5f56; }
.reg-sort:focus-visible { outline: 2px solid #0b5f56; outline-offset: 2px; }
.reg-link { color: #0b5f56; text-decoration: underline; text-decoration-color: #9cc9c3; text-underline-offset: 2px; }
.reg-link:hover { text-decoration-color: currentColor; }
`
