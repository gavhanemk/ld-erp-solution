'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Plus,
  Search,
  RefreshCw,
  AlertCircle,
  Pencil,
  Ban,
  Trash2,
  X,
  Download,
  Loader2,
} from 'lucide-react'
import { api, ApiError, currentUser, masterResource, tokens, type ListParams, type Paginated } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { MasterFormDialog, type FormField } from './MasterFormDialog'
import { FilterMenu, type FilterChoice } from './FilterMenu'
import { DeleteDialog } from './DeleteDialog'
import { useAppSettings } from '@/lib/appSettings'

export interface Column<T> {
  key: string
  header: string
  /** Renders the cell. Falls back to the raw value at `key` when omitted. */
  render?: (row: T) => React.ReactNode
  align?: 'left' | 'right' | 'center'
  /** Only columns the API whitelists may be sorted; others render unclickable. */
  sortable?: boolean
  className?: string
  /**
   * A set width for a short column (a code, a figure, a badge), so a list of
   * few columns does not spread them over the whole card; the columns left
   * without one share the room that is over. Unset, as before, on every list
   * that does not ask.
   */
  width?: number | string
}

type Row = Record<string, unknown>
type Picked = Record<string, string[]>

/**
 * A dropdown filter over the list. The API has to accept `key` as a filter
 * (see `filters` in the route's crudRouter options).
 */
export interface FilterDef {
  /** Query parameter the choices are sent as. */
  key: string
  label: string
  /** Fixed choices, for an enum like item type. */
  options?: { value: string; label: string }[]
  /** Or choices loaded from another master. */
  optionsFrom?: {
    resource: string
    /** Keeps only the rows to offer, given what the other filters have ticked. */
    filter?: (row: Row, picked: Picked) => boolean
    /** Defaults to the row's name. Sees what else is ticked, to say less when it can. */
    label?: (row: Row, picked: Picked) => string
  }
  /** The facet whose counts label each choice. */
  facet?: string
  /**
   * Or choices read off the facet itself, for a typed-in column with no
   * master behind it (a style's season, fabric, fit): every value in use,
   * each its own label.
   */
  valuesFromFacet?: boolean
  /** The order of those values, where A to Z is not it: sizes S, M, L. */
  sortValues?: (a: string, b: string) => number
  /** How each of those values reads: credit days 30 as "30 days". */
  valueLabel?: (value: string) => string
  /**
   * For a count that has to be added up rather than read off: a main
   * category counts the items under its sub-categories too.
   */
  count?: (value: string, counts: Record<string, number>, rows: Row[]) => number
  /** Offers "not set" as a choice of its own, under this label. */
  noneLabel?: string
  /** Emptied when this other filter changes, as a sub-category is by its category. */
  dependsOn?: string
}

interface MasterTableProps<T> {
  title: string
  /** Master endpoint segment, e.g. 'customers' for /api/masters/customers. */
  resource: string
  columns: Column<T>[]
  searchPlaceholder?: string
  defaultSort?: string
  /** Rendered in the header, typically a "New ..." link. */
  actions?: React.ReactNode
  /** Called after a record is saved here, for a page that shows figures worked out from the list. */
  onChanged?: () => void
  /** Called with the record a "New" form has just made: a page can open what comes next (an item's variants). */
  onCreated?: (row: T) => void
  /** Extra query parameters merged into every list request. */
  filters?: ListParams
  emptyMessage?: string
  /**
   * Form definition. Supplying it turns on the New button and the per-row
   * edit and deactivate actions; omitting it leaves the table read-only.
   */
  formFields?: FormField[]
  /** Fields per row in the form on a wide screen. */
  formColumns?: 3 | 4
  /** A wider form card, for a master with many fields (suppliers). */
  formWide?: boolean
  /** Singular noun used in the dialog heading, e.g. "Customer". */
  entityName?: string
  /**
   * No longer needed (3 Dec 2026): every master offers Delete beside
   * Deactivate to an Admin or Super Admin. The box says what would be cleared
   * or moved, or what uses it, before anything is done.
   */
  allowDelete?: boolean
  /** What the delete box tells the person to do about what stops a delete. */
  deleteRefusedHint?: string
  /**
   * The master has no active flag (sizes): no "Active only" tick, nothing
   * sent for it, and no Deactivate. Pair with allowDelete.
   */
  noActiveFlag?: boolean
  /** Changing this reloads the list, for a change made outside it (an import). */
  refreshKey?: number
  /**
   * Offers Export: the list as a spreadsheet, as filtered, searched and
   * sorted on screen, every page of it. The route must allow it (the
   * crudRouter's `exportSheet`).
   */
  exportable?: boolean
  /** Dropdown filters shown beside the search. */
  filterDefs?: FilterDef[]
  /**
   * Opens the page's own form for a new record instead of the generic one —
   * for a master whose new rows need values the edit form does not show.
   */
  onNew?: () => void
  /** Likewise for editing a row: the page's own form instead of the generic one. */
  onEdit?: (row: T) => void
  /** Shown between the heading and the search, for a page's own tabs. */
  subHeader?: React.ReactNode
  /** Told when "Active only" is ticked or not, for figures the page shows beside the list. */
  onActiveOnlyChange?: (activeOnly: boolean) => void
  /** A set width for the Actions column, with the columns' own widths (Parameters). */
  actionsWidth?: number | string
  /**
   * Query parameters sent with the list and its filter counts but not with
   * Export: Items lists parents only (`variants=false`), its variants folded
   * under them, while its sheet still has every variant on a line of its own.
   */
  listOnlyFilters?: ListParams
  /**
   * Rows that open to show rows of their own beneath them, indented, with the
   * same columns and the same Edit and Deactivate (an item's colour and size
   * variants under it, 1 Dec 2026). Unset, every list is as before.
   */
  subRows?: SubRows<T>
  /** "Add Lavender to FAB-005" on a look-alike found on Save: the form closes and the colour is added there. */
  onAddColour?: (row: Record<string, unknown>, colour: string) => void
  /** A page's own buttons for a row, first in its Actions (a style's Barcodes, 22 Dec 2026). Unset, every list is as before. */
  rowActions?: (row: T) => React.ReactNode
  /**
   * A panel of the page's own that opens under a row, across the whole list (a style's colours, 23 Dec 2026).
   * Unlike subRows it has columns of its own. Which rows are open is the page's, so a cell can open one too.
   * Unset, every list is as before.
   */
  expand?: ExpandRows<T>
  /** Rows as tight as the purchase lists' (table-compact), for a list whose cells carry two lines. Unset, as before. */
  compact?: boolean
}

export interface ExpandRows<T> {
  /** Whether the row has anything to open: a row without has no arrow. */
  can: (row: T) => boolean
  isOpen: (row: T) => boolean
  toggle: (row: T) => void
  /** The arrow's words for a screen reader: "Show the colours of LD-SH-2601". */
  label: (row: T, open: boolean) => string
  render: (row: T) => React.ReactNode
}

export interface SubRows<T> {
  /** How many it has: a row with none has nothing to open. */
  count: (row: T) => number
  /** The list request for a row's own rows (`parentItemId`, sorted by code); "Active only" is added to it. */
  query: (row: T) => ListParams
  /** Opened without a click: a parent found by a search for one of its own rows. */
  openWhen?: (row: T, search: string) => boolean
  /** The toggle's words for a screen reader: "Show the 2 variants of FAB-003". */
  label: (row: T, open: boolean) => string
  /** Said under an open row with nothing to show: "No active variants". */
  emptyText?: (activeOnly: boolean) => string
}

export function MasterTable<T extends { id: string; isActive?: boolean }>({
  title,
  resource,
  columns,
  searchPlaceholder = 'Search...',
  defaultSort,
  actions,
  onChanged,
  onCreated,
  filters,
  emptyMessage = 'Nothing here yet.',
  formFields,
  formColumns,
  formWide = false,
  entityName,
  filterDefs = [],
  allowDelete = false,
  deleteRefusedHint,
  noActiveFlag = false,
  refreshKey = 0,
  exportable = false,
  onNew,
  onEdit,
  subHeader,
  onActiveOnlyChange,
  actionsWidth,
  listOnlyFilters,
  subRows,
  onAddColour,
  rowActions,
  expand,
  compact,
}: MasterTableProps<T>) {
  const [rows, setRows] = useState<T[]>([])
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [activeOnly, setActiveOnly] = useState(true)
  const [sort, setSort] = useState(defaultSort)
  const [order, setOrder] = useState<'asc' | 'desc'>('asc')

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<T | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  // The record whose delete box is open, and what the last delete did.
  const [deleting, setDeleting] = useState<T | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Rows per page comes from Settings -> Preferences.
  const { rowsPerPage } = useAppSettings()

  const client = useMemo(() => masterResource<T>(resource), [resource])
  // Editable through the generic form, or through the page's own forms for both.
  const editable = Boolean(formFields?.length || (onNew && onEdit))
  // Delete for good, on every master, is an Admin's or Super Admin's (3 Dec 2026); the server refuses one in use, saying where.
  const mayDelete = isAdminRole(currentUser()?.role)
  const singular = entityName ?? title.replace(/s$/, '')

  // Typing shouldn't fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 350)
    return () => clearTimeout(timer)
  }, [search])

  // What each dropdown has ticked, by query parameter.
  const [picked, setPicked] = useState<Picked>({})
  // The rows each master-backed dropdown offers, loaded once.
  const [filterRows, setFilterRows] = useState<Record<string, Row[]>>({})
  // Per facet, how many records each value would leave.
  const [facetCounts, setFacetCounts] = useState<Record<string, Record<string, number>> | null>(
    null,
  )

  // A new search or filter invalidates the current page number.
  const pickedKey = JSON.stringify(picked)
  useEffect(() => {
    setPage(1)
  }, [debouncedSearch, activeOnly, pickedKey])
  useEffect(() => {
    onActiveOnlyChange?.(activeOnly)
  }, [activeOnly, onActiveOnlyChange])

  // Everything that narrows the list, as the API takes it. The list and the
  // counts are asked the same question, so they can never disagree.
  const filtersKey = JSON.stringify(filters)
  const narrowing = useMemo<ListParams>(() => {
    const params: ListParams = {
      q: debouncedSearch || undefined,
      active: activeOnly && !noActiveFlag ? true : undefined,
      ...filters,
    }
    for (const [key, values] of Object.entries(picked)) {
      if (values.length) params[key] = values.join(',')
    }
    return params
    // Compared by contents: `filters` is an object literal at most call sites.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, activeOnly, pickedKey, filtersKey])
  // The list and its counts; Export takes `narrowing` alone.
  const listOnlyKey = JSON.stringify(listOnlyFilters ?? {})
  const listNarrowing = useMemo<ListParams>(
    () => ({ ...narrowing, ...listOnlyFilters }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [narrowing, listOnlyKey],
  )

  // Dropdowns fed from another master load their rows once.
  const filterDefsKey = filterDefs.map((f) => f.key).join()
  useEffect(() => {
    let cancelled = false
    for (const def of filterDefs) {
      if (!def.optionsFrom) continue
      masterResource<Row>(def.optionsFrom.resource)
        .list({ limit: 200, active: true })
        .then((res) => {
          if (!cancelled) setFilterRows((prev) => ({ ...prev, [def.key]: res.data }))
        })
        .catch(() => {
          if (!cancelled) setFilterRows((prev) => ({ ...prev, [def.key]: [] }))
        })
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterDefsKey])

  // The counts follow the search and every filter; the newest request wins.
  const facetRequest = useRef(0)
  const hasFacets = filterDefs.some((f) => f.facet)
  useEffect(() => {
    if (!hasFacets) return
    const id = ++facetRequest.current
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(listNarrowing)) {
      if (v !== undefined && v !== '') qs.set(k, String(v))
    }
    api
      .get<{ data: Record<string, Record<string, number>> }>(`/masters/${resource}/facets?${qs}`)
      .then((res) => {
        if (id === facetRequest.current) setFacetCounts(res.data)
      })
      .catch(() => {
        // Without counts the dropdowns still filter; they just show no numbers.
        if (id === facetRequest.current) setFacetCounts({})
      })
  }, [listNarrowing, resource, hasFacets])

  // Every value a facet-fed dropdown has offered, so a value the other
  // filters narrow to nought stays in its list with 0 rather than vanishing.
  const facetValuesSeen = useRef<Record<string, Set<string>>>({})

  const choicesFor = (def: FilterDef): FilterChoice[] | undefined => {
    const counts = def.facet && facetCounts ? (facetCounts[def.facet] ?? {}) : undefined
    const countOf = (value: string, rows: Row[]) =>
      counts === undefined
        ? undefined
        : def.count
          ? def.count(value, counts, rows)
          : (counts[value] ?? 0)

    let list: FilterChoice[]
    if (def.valuesFromFacet) {
      if (!counts) return undefined
      const seen = (facetValuesSeen.current[def.key] ??= new Set())
      for (const v of Object.keys(counts)) if (v && v !== 'none') seen.add(v)
      for (const v of picked[def.key] ?? []) if (v !== 'none') seen.add(v)
      list = [...seen]
        // Numbers by value: 28, 30 … 40, not 28, 300, 30.
        .sort(def.sortValues ?? ((a, b) => a.localeCompare(b, undefined, { numeric: true })))
        .map((v) => ({ value: v, label: def.valueLabel ? def.valueLabel(v) : v, count: counts[v] ?? 0 }))
      // Typed-in columns hold both nothing and an empty string; both are "not set".
      if (def.noneLabel) {
        list.push({ value: 'none', label: def.noneLabel, count: (counts.none ?? 0) + (counts[''] ?? 0) })
      }
      return list
    } else if (def.optionsFrom) {
      const rows = filterRows[def.key]
      if (!rows) return undefined
      const { filter, label } = def.optionsFrom
      list = rows
        .filter((r) => !filter || filter(r, picked))
        .map((r) => ({
          value: String(r.id),
          label: label ? label(r, picked) : String(r.name ?? r.id),
          count: countOf(String(r.id), rows),
        }))
    } else {
      list = (def.options ?? []).map((o) => ({ ...o, count: countOf(o.value, []) }))
    }
    if (def.noneLabel) list.push({ value: 'none', label: def.noneLabel, count: countOf('none', []) })
    return list
  }

  const setFilter = (key: string, values: string[]) =>
    setPicked((prev) => {
      const next = { ...prev, [key]: values }
      for (const def of filterDefs) if (def.dependsOn === key) next[def.key] = []
      return next
    })

  // Each ticked choice as a removable chip, named as it is in its list.
  const chips = filterDefs.flatMap((def) => {
    const values = picked[def.key] ?? []
    if (!values.length) return []
    const choices = choicesFor(def) ?? []
    return values.map((value) => ({
      key: def.key,
      value,
      text: `${def.label}: ${choices.find((c) => c.value === value)?.label ?? '…'}`,
    }))
  })
  const narrowed = chips.length > 0 || Boolean(debouncedSearch)

  // Responses can arrive out of order; only the newest request may render.
  const requestId = useRef(0)

  /*
   * Rows opened to show their own rows (subRows): which are open, and what
   * each holds once read. Kept in a ref too, so a reload of the list keeps
   * open what was open without waiting for a render.
   */
  const openIds = useRef<Set<string>>(new Set())
  const [openRows, setOpenRows] = useState<Set<string>>(new Set())
  const [subData, setSubData] = useState<Record<string, { rows?: T[]; error?: string }>>({})
  const activeOnlyRef = useRef(activeOnly)
  activeOnlyRef.current = activeOnly && !noActiveFlag
  const loadSubRows = useCallback(
    async (row: T) => {
      if (!subRows) return
      try {
        const res = await client.list({ limit: 200, ...subRows.query(row), active: activeOnlyRef.current ? true : undefined })
        setSubData((d) => ({ ...d, [row.id]: { rows: res.data } }))
      } catch (err) {
        setSubData((d) => ({ ...d, [row.id]: { error: err instanceof ApiError ? err.message : 'Could not load them.' } }))
      }
    },
    [client, subRows],
  )
  const toggleRow = (row: T) => {
    const next = new Set(openIds.current)
    if (next.has(row.id)) next.delete(row.id)
    else {
      next.add(row.id)
      void loadSubRows(row)
    }
    openIds.current = next
    setOpenRows(next)
  }

  const load = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)

    try {
      const res: Paginated<T> = await client.list({
        page,
        limit: rowsPerPage,
        sort,
        order,
        ...listNarrowing,
      })

      if (id !== requestId.current) return
      setRows(res.data)
      if (subRows) {
        // Rows opened before stay open while still listed; a search opens those it found through their own rows.
        const q = String(listNarrowing.q ?? '')
        const next = new Set(
          res.data
            .filter((r) => subRows.count(r) > 0 && (openIds.current.has(r.id) || (q && subRows.openWhen?.(r, q))))
            .map((r) => r.id),
        )
        openIds.current = next
        setOpenRows(new Set(next))
        for (const r of res.data) if (next.has(r.id)) void loadSubRows(r)
      }
      setPagination({
        page: res.pagination.page,
        pages: res.pagination.pages,
        total: res.pagination.total,
      })
    } catch (err) {
      if (id !== requestId.current) return
      setError(
        err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?',
      )
      setRows([])
    } finally {
      if (id === requestId.current) setLoading(false)
    }
    // loadSubRows reads only refs and stable values; subRows is the page's, memoised there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, page, rowsPerPage, sort, order, listNarrowing])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  // Back on this tab after adding one somewhere else (a contractor from a
  // routing, in another tab): the list catches up without a reload.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [load])

  /**
   * Masters are referenced by transactions forever, so the API deactivates
   * rather than deletes. The wording here has to match that or it reads as
   * destructive.
   */
  const deactivate = async (row: T) => {
    const label = (row as Record<string, unknown>).name ?? (row as Record<string, unknown>).code
    if (
      !window.confirm(
        `Deactivate ${label}?\n\nIt stays in the system and on past documents, but stops appearing in new ones. You can reactivate it later by editing it.`,
      )
    ) {
      return
    }

    setActionError(null)
    try {
      await client.deactivate(row.id)
      await load()
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Could not deactivate. Is the API running?',
      )
    }
  }

  const [exporting, setExporting] = useState(false)
  /** What is on screen, every page, as a file handed to the browser. */
  const exportList = async () => {
    setExporting(true)
    setActionError(null)
    try {
      const qs = new URLSearchParams({ order })
      if (sort) qs.set('sort', sort)
      for (const [k, v] of Object.entries(narrowing)) {
        if (v !== undefined && v !== '') qs.set(k, String(v))
      }
      const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api'
      const res = await fetch(`${base}/masters/${resource}/export?${qs}`, {
        headers: { Authorization: `Bearer ${tokens.access() ?? ''}` },
      })
      if (!res.ok) throw new Error(`The export could not be made (${res.status}).`)
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `${resource}.xlsx`
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'The export could not be made.')
    } finally {
      setExporting(false)
    }
  }

  /**
   * One line of the list. A row of another's (`sub`) is indented under it,
   * on a faint ground; a row with rows of its own has the toggle that opens
   * them, before its first cell.
   */
  const renderRow = (row: T, i: number, sub: boolean) => {
    const own = subRows && !sub ? subRows.count(row) : 0
    const open = openRows.has(row.id)
    return (
      <tr
        key={sub ? `sub-${row.id}` : row.id}
        className={[row.isActive === false ? 'opacity-50' : '', sub ? 'bg-secondary/40' : ''].filter(Boolean).join(' ')}
        data-row
        data-sub-row={sub || undefined}
        tabIndex={i === 0 ? 0 : -1}
      >
        {/* Its own first column, as on the purchase lists: the button that opens the row's panel. */}
        {expand && (
          <td className="!pr-0">
            {!sub && expand.can(row) && (
              <button
                type="button"
                className="bg-primary/10 text-primary hover:bg-primary/20 flex h-7 w-7 items-center justify-center rounded-lg transition-colors"
                onClick={(e) => {
                  e.stopPropagation()
                  expand.toggle(row)
                }}
                aria-expanded={expand.isOpen(row)}
                aria-label={expand.label(row, expand.isOpen(row))}
                title={expand.label(row, expand.isOpen(row))}
              >
                {expand.isOpen(row) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            )}
          </td>
        )}
        {columns.map((col, c) => {
          const cell = col.render ? col.render(row) : (((row as Record<string, unknown>)[col.key] as React.ReactNode) ?? '—')
          return (
            <td
              key={col.key}
              className={[col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : '', col.className ?? '']
                .filter(Boolean)
                .join(' ')}
            >
              {c === 0 && subRows ? (
                <div className={`flex items-start gap-1 ${sub ? 'pl-7' : ''}`}>
                  {sub ? (
                    <CornerDownRight size={13} className="text-muted-foreground mt-0.5 shrink-0" aria-hidden />
                  ) : own > 0 ? (
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground -ml-1 shrink-0 rounded p-0.5"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleRow(row)
                      }}
                      aria-expanded={open}
                      aria-label={subRows.label(row, open)}
                      title={subRows.label(row, open)}
                    >
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  ) : (
                    // The same room on a row with nothing to open, so the first column lines up.
                    <span className="w-[18px] shrink-0" aria-hidden />
                  )}
                  <div className="min-w-0">{cell}</div>
                </div>
              ) : (
                cell
              )}
            </td>
          )
        })}
        {editable && (
          <td className="text-right whitespace-nowrap">
            {rowActions?.(row)}
            <button
              className="btn-ghost p-1.5"
              title={`Edit ${singular.toLowerCase()}`}
              aria-label={`Edit ${singular.toLowerCase()}`}
              data-row-open
              onClick={() => {
                if (onEdit) return onEdit(row)
                setEditing(row)
                setDialogOpen(true)
              }}
            >
              <Pencil size={14} />
            </button>
            {/* Kept in place but hidden on an inactive row, so the
              Delete beside it stays in the same column on every row. */}
            {!noActiveFlag && (
              <button
                className={`btn-ghost p-1.5 text-red-400 ${row.isActive === false ? 'invisible' : ''}`}
                title={`Deactivate ${singular.toLowerCase()}`}
                aria-label={`Deactivate ${singular.toLowerCase()}`}
                onClick={() => void deactivate(row)}
              >
                <Ban size={14} />
              </button>
            )}
            {mayDelete && (
              <button
                className="btn-ghost p-1.5 text-red-500"
                title={`Delete ${singular.toLowerCase()} permanently`}
                aria-label={`Delete ${singular.toLowerCase()} permanently`}
                onClick={() => {
                  setActionError(null)
                  setNotice(null)
                  setDeleting(row)
                }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </td>
        )}
      </tr>
    )
  }

  const toggleSort = (key: string) => {
    if (sort === key) {
      setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))
    } else {
      setSort(key)
      setOrder('asc')
    }
  }

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">
            {loading && rows.length === 0
              ? 'Loading...'
              : `${pagination.total} record${pagination.total === 1 ? '' : 's'}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => void load()} className="btn-secondary" title="Refresh">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          {actions}
          {exportable && (
            <button
              type="button"
              onClick={() => void exportList()}
              className="btn-secondary"
              disabled={exporting || pagination.total === 0}
              title={narrowed ? 'Export the rows the filters leave' : 'Export every row'}
            >
              {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              Export
            </button>
          )}
          {editable && (
            <button
              onClick={() => {
                if (onNew) return onNew()
                setEditing(null)
                setDialogOpen(true)
              }}
              className="btn-primary"
              data-hotkey="new"
              aria-keyshortcuts="Alt+N"
            >
              <Plus size={16} />
              New {singular}
            </button>
          )}
        </div>
      </div>

      {subHeader}

      {/* Raised above the table so an open dropdown lies over it, not under it. */}
      <div className="glass-card relative z-20 space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-10 min-w-60 flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
            <Search size={15} className="text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              data-hotkey="search"
              aria-label={`Search ${title.toLowerCase()}`}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-muted-foreground hover:text-foreground"
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {filterDefs.map((def) => (
            <FilterMenu
              key={def.key}
              label={def.label}
              choices={choicesFor(def)}
              selected={picked[def.key] ?? []}
              onChange={(values) => setFilter(def.key, values)}
            />
          ))}

          {!noActiveFlag && (
          <label className="ml-1 flex cursor-pointer select-none items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={activeOnly}
              onChange={(e) => setActiveOnly(e.target.checked)}
              className="accent-teal-500"
            />
            Active only
          </label>
          )}
        </div>

        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {chips.map((c) => (
              <span
                key={`${c.key}:${c.value}`}
                className="border-primary/30 bg-primary/10 inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs text-foreground"
              >
                {c.text}
                <button
                  type="button"
                  onClick={() =>
                    setFilter(
                      c.key,
                      (picked[c.key] ?? []).filter((v) => v !== c.value),
                    )
                  }
                  className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label={`Remove ${c.text}`}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => {
                setPicked({})
                setSearch('')
              }}
              className="text-primary text-xs font-medium hover:underline"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      {/* What the last delete did, in the API's words: "Embroidery QC deleted.
        1 operation and 1 routing step moved to Embroidery." Or what the last
        save did beyond its own record: "Symbol changed. 2 styles print the new one: …" */}
      {notice && (
        <div className="glass-card flex items-start justify-between gap-3 border-emerald-500/40 p-4">
          <p className="text-sm text-foreground">{notice}</p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {(error || actionError) && (
        <div className="glass-card p-4 flex items-start gap-3 border-red-500/40">
          <AlertCircle size={18} className="text-red-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-red-400">
              {error ? `Could not load ${title}` : 'Action failed'}
            </p>
            <p className="text-xs text-muted-foreground mt-1">{error ?? actionError}</p>
          </div>
        </div>
      )}

      <div className="glass-card p-6">
        <div className="overflow-x-auto">
          <table className={compact ? 'data-table table-compact' : 'data-table'}>
            <thead>
              <tr>
                {expand && <th style={{ width: 44 }} aria-label="Open" />}
                {columns.map((col) => (
                  <th
                    key={col.key}
                    // Inline, because the stylesheet's `.data-table > thead > tr > th`
                    // sets text-left at a weight a `text-right` class cannot beat,
                    // which left a number's heading at the far side of its column.
                    style={col.align || col.width !== undefined ? { textAlign: col.align, width: col.width } : undefined}
                    className={col.sortable ? 'cursor-pointer select-none hover:text-foreground' : undefined}
                    onClick={col.sortable ? () => toggleSort(col.key) : undefined}
                    // A sortable heading sorts from the keyboard as well: Tab to it, Enter.
                    tabIndex={col.sortable ? 0 : undefined}
                    onKeyDown={
                      col.sortable
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              toggleSort(col.key)
                            }
                          }
                        : undefined
                    }
                    aria-sort={sort === col.key ? (order === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {col.header}
                    {sort === col.key && (order === 'asc' ? ' ↑' : ' ↓')}
                  </th>
                ))}
                {editable && <th style={{ textAlign: 'right', width: actionsWidth }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 &&
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={`skeleton-${i}`}>
                    {expand && <td />}
                    {columns.map((col) => (
                      <td key={col.key}>
                        <div className="skeleton h-4 w-24" />
                      </td>
                    ))}
                  </tr>
                ))}

              {!loading && rows.length === 0 && !error && (
                <tr>
                  <td
                    colSpan={columns.length + (editable ? 1 : 0) + (expand ? 1 : 0)}
                    className="text-center py-10 text-muted-foreground"
                  >
                    {narrowed
                      ? `Nothing matches${debouncedSearch ? ` "${debouncedSearch}"` : ''}${
                          chips.length ? ' with these filters' : ''
                        }.`
                      : emptyMessage}
                  </td>
                </tr>
              )}

              {/* A line takes focus: ↑ ↓ move, Enter opens it to edit. The
                first is reached with Tab, the rest with the arrows. */}
              {rows.flatMap((row, i) => {
                const open = openRows.has(row.id)
                const under = open ? subData[row.id] : undefined
                const span = columns.length + (editable ? 1 : 0) + (expand ? 1 : 0)
                return [
                  renderRow(row, i, false),
                  ...(expand && expand.can(row) && expand.isOpen(row)
                    ? [
                        <tr key={`${row.id}-panel`} data-panel-row>
                          <td colSpan={span} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                            {expand.render(row)}
                          </td>
                        </tr>,
                      ]
                    : []),
                  ...(open && !under
                    ? [
                        <tr key={`${row.id}-loading`}>
                          <td colSpan={span} className="text-muted-foreground py-2 pl-10 text-xs">
                            <Loader2 size={12} className="mr-1.5 inline animate-spin" /> Loading…
                          </td>
                        </tr>,
                      ]
                    : []),
                  ...(under?.error
                    ? [
                        <tr key={`${row.id}-error`}>
                          <td colSpan={span} className="py-2 pl-10 text-xs text-red-400">
                            {under.error}
                          </td>
                        </tr>,
                      ]
                    : []),
                  ...(under?.rows && !under.rows.length
                    ? [
                        <tr key={`${row.id}-none`}>
                          <td colSpan={span} className="text-muted-foreground py-2 pl-10 text-xs">
                            {subRows?.emptyText?.(activeOnly && !noActiveFlag) ?? 'Nothing under it.'}
                          </td>
                        </tr>,
                      ]
                    : []),
                  ...(under?.rows ?? []).map((sub) => renderRow(sub, -1, true)),
                ]
              })}
            </tbody>
          </table>
        </div>

        {pagination.pages > 1 && (
          <div className="flex items-center justify-between pt-4 mt-4 border-t border-border">
            <p className="text-xs text-muted-foreground">
              Page {pagination.page} of {pagination.pages}
            </p>
            <div className="flex items-center gap-2">
              <button
                className="btn-ghost"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={16} />
                Previous
              </button>
              <button
                className="btn-ghost"
                disabled={page >= pagination.pages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {deleting && (
        <DeleteDialog
          resource={resource}
          id={deleting.id}
          name={String(
            (deleting as Record<string, unknown>).name ??
              (deleting as Record<string, unknown>).label ??
              (deleting as Record<string, unknown>).code ??
              singular,
          )}
          entityName={singular}
          refusedHint={deleteRefusedHint}
          onClose={() => setDeleting(null)}
          onDeleted={(message) => {
            setDeleting(null)
            setNotice(message)
            void load()
          }}
        />
      )}

      {editable && formFields && (
        <MasterFormDialog<T>
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          onSaved={(notice) => {
            if (notice) setNotice(notice)
            void load()
            onChanged?.()
          }}
          onCreated={onCreated}
          resource={resource}
          fields={formFields}
          record={editing}
          title={singular}
          columns={formColumns}
          wide={formWide}
          // "View / edit" on a look-alike found on Save opens it in this form instead.
          onOpenExisting={(row) => setEditing(row as T)}
          onAddColour={
            onAddColour
              ? (row, colour) => {
                  setDialogOpen(false)
                  onAddColour(row, colour)
                }
              : undefined
          }
        />
      )}
    </div>
  )
}

/** Shared cell renderer for the active/inactive flag every master carries. */
export function ActiveBadge({ isActive }: { isActive?: boolean }) {
  return isActive === false ? (
    <span className="badge-neutral">Inactive</span>
  ) : (
    <span className="badge-success">Active</span>
  )
}

export { Plus }
