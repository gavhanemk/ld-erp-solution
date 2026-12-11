'use client'
import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { FlaskConical, RefreshCw, Search } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { SAMPLE_RETURN_KEY } from './SampleRegister'
import { registerParams, registerSearch } from './samplingFlow'

/** One column of a Sampling list: its heading and how its cells sit. */
export interface ListColumn {
  key: string
  label: string
  /** Figures to the right, dates on one line… applied to the heading and the cells. */
  align?: 'right'
  /** The column that takes the spare width, cut to fit. */
  wide?: boolean
}

const PAGE = 25

/**
 * One Sampling tab's list across all samples (11 Dec 2026): a heading, a
 * search box, and a table one field a column, as the purchase lists are. The
 * search and page live in the address, and a row's "Open" remembers it, so
 * "Requests" on the sample comes back to the list as it was left.
 */
export function SamplingList<T>(props: {
  title: string
  subtitle: string
  /** The API address for a search: GET returning `{ data: T[] }`. */
  source: (q: string) => string
  columns: ListColumn[]
  cell: (key: string, row: T) => React.ReactNode
  rowKey: (row: T) => string
  /** Where the row's Open goes: the sample, at the step the row is about. */
  openHref: (row: T) => string
  searchHint: string
  empty: string
  /** What a row is, for the count under the table: ["line", "lines"]. */
  noun: [string, string]
  /** Beside Open: a print of the row's own paper, say. */
  extra?: (row: T) => React.ReactNode
  /** The row buttons' column, wider for more than one extra button. */
  actionsWidth?: number
}) {
  return (
    <Suspense fallback={null}>
      <List {...props} />
    </Suspense>
  )
}

function List<T>({
  title,
  subtitle,
  source,
  columns,
  cell,
  rowKey,
  openHref,
  searchHint,
  empty,
  noun,
  extra,
  actionsWidth,
}: Parameters<typeof SamplingList<T>>[0]) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [initial] = useState(() => registerParams(params.toString()))
  const [q, setQ] = useState(initial.q),
    [search, setSearch] = useState(initial.q),
    [page, setPage] = useState(initial.page)
  const [rows, setRows] = useState<T[] | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  const here = (() => {
    const qs = registerSearch({ q: search, page, showCancelled: true, due: '' })
    return qs ? `${pathname}?${qs}` : pathname
  })()
  const current = params.toString() ? `${pathname}?${params.toString()}` : pathname
  useEffect(() => {
    if (here !== current) router.replace(here, { scroll: false })
  }, [here, current, router])
  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setRows((await api.get<{ data: T[] }>(source(search))).data)
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load this list.'))
    } finally {
      setLoading(false)
    }
    // `source` is a fresh function each render; the address it makes is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])
  useEffect(() => {
    void load()
  }, [load])
  const rememberReturn = () => {
    try {
      sessionStorage.setItem(SAMPLE_RETURN_KEY, here)
    } catch {
      // Private windows may refuse storage: Back then goes to Sample Requests.
    }
  }
  const all = rows ?? []
  const pages = Math.max(1, Math.ceil(all.length / PAGE))
  const shown = all.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE)
  const headClass = (c: ListColumn) =>
    `whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''} ${c.wide ? 'w-full min-w-[8rem]' : ''}`
  const cellClass = (c: ListColumn) =>
    c.wide ? 'w-full max-w-0 min-w-[8rem] truncate' : `whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums' : ''}`

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      {error && (
        <p className="warn-text" role="alert">
          {error}
        </p>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
          setSearch(q)
        }}
      >
        <input
          className="form-input"
          style={{ flex: '1 1 260px', width: 'auto' }}
          aria-label={`Search ${title}`}
          placeholder={searchHint}
          data-hotkey="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn-secondary">
          <Search size={15} /> Search
        </button>
        {search && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setQ('')
              setSearch('')
              setPage(1)
            }}
          >
            Clear search
          </button>
        )}
      </form>
      <div className="glass-card overflow-hidden p-0">
        <ScrollableTable>
          <table className="data-table table-compact min-w-full">
            <thead>
              <tr className="bg-secondary">
                {columns.map((c) => (
                  <th key={c.key} className={headClass(c)}>
                    {c.label}
                  </th>
                ))}
                <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ width: actionsWidth ?? (extra ? 160 : 84) }}>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row, ri) => (
                <tr key={rowKey(row)} data-row tabIndex={ri === 0 ? 0 : -1}>
                  {columns.map((c) => (
                    <td key={c.key} className={cellClass(c)}>
                      {cell(c.key, row)}
                    </td>
                  ))}
                  <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {extra?.(row)}
                      <Link
                        className="btn-secondary h-8 px-3 text-xs"
                        data-row-open
                        href={openHref(row)}
                        onClick={rememberReturn}
                      >
                        Open
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
        {!shown.length && (
          <div className="p-10 text-center">
            <FlaskConical size={28} className="text-muted-foreground mx-auto mb-3" />
            <p className="font-medium">{loading || rows === null ? 'Loading…' : search ? 'Nothing matches that search' : 'Nothing here right now'}</p>
            <p className="text-muted-foreground mt-2 text-sm">{search ? searchHint : empty}</p>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between text-sm">
        <p>
          {all.length} {all.length === 1 ? noun[0] : noun[1]} · page {Math.min(page, pages)} of {pages}
        </p>
        <div className="flex gap-2">
          <button className="btn-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </button>
          <button className="btn-secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </button>
        </div>
      </div>
    </div>
  )
}
