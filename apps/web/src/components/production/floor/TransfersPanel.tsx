'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, ClipboardCheck, ExternalLink, Printer, Scale, Search, Truck, Undo2 } from 'lucide-react'
import { api, ApiError, can, type Paginated } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { formatDate } from '@/lib/utils'
import { useAppSettings } from '@/lib/appSettings'
import { EASY_SIDEWAYS_BAR, ScrollableTable, TABLE_FOOT_ROOM } from '@/components/tables/ScrollableTable'
import { Pagination } from '@/components/tables/Pagination'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { CountInDialog } from '@/components/production/floor/CountInDialog'
import { SettleDialog } from '@/components/production/floor/SettleDialog'
import { transferStatus } from '@/components/production/floor/transferStatus'
import { BoardView } from '@/components/production/floor/BoardView'
import { BrandTag } from '@/components/sales/brand'
import { TransferDetailDialog, mayTakeBack, type TransferRow } from '@/components/production/floor/TransferDetailDialog'
import { pcs, sheetHref, type FlowTransfer, type JobCardDetail } from '@/components/production/floor/types'
import { moCustomer } from '@/components/production/moCustomer'
import { TransportDialog } from '@/components/inventory/jobWorkOrders/TransportDialog'

/** A challan to a unit, as the list reads it: its transport and the e-way check kept on it. */
type WithTransport = TransferRow & {
  transporter?: string | null
  lrNumber?: string | null
  lrDate?: string | null
  eWayBillNo?: string | null
  eWayBillDate?: string | null
  eWayRequired?: boolean | null
  eWayReason?: string | null
}
const transportOf = (t: TransferRow) => t as WithTransport
/** A challan to a unit that has not been cancelled: its transport and e-way bill can be added or put right. */
/** A cell's first line, and the small grey line under it — the purchase lists' two. */
const tMain = 'text-foreground text-[13px] leading-snug'
const tUnder = 'text-muted-foreground text-[11px] leading-tight mt-0.5'
const TRANSFER_ACTIONS = 220

const takesTransport = (t: TransferRow) => !!t.vendor && t.status !== 'CANCELLED' && can('production', 'edit')

/**
 * Production Floor's "Job cards" and "Transfer cards" tabs (until 12 Nov 2026
 * the Process Transfers page).
 *
 * Process transfers: every handover of a job card's bundles from one
 * department to the next, in the route's order — on our floor, counted in
 * where it arrives, or out to a unit on a job-work challan, back when the unit
 * returns the pieces. It opens on the board: each job card's route with where
 * its pieces are and what to do next. The other tabs are the transfer cards
 * themselves — what needs doing (to count in, short, at outside units) and
 * what is done; each row says in words where the transfer stands and has the
 * one button it needs.
 */

type View = 'board' | 'count' | 'short' | 'units' | 'received' | 'all'
const VIEWS: Array<{ key: View; label: string; empty: string }> = [
  { key: 'board', label: 'Work cards', empty: '' },
  { key: 'count', label: 'To count in', empty: 'Nothing is waiting to be counted in. Transfers sent from one department to the next show here until the receiving department counts them in.' },
  { key: 'short', label: 'Short', empty: 'No transfer is short. One that arrived with fewer pieces than were sent shows here until it is settled.' },
  { key: 'units', label: 'At outside units', empty: 'Nothing is with an outside unit.' },
  { key: 'received', label: 'Received', empty: 'Nothing received yet.' },
  { key: 'all', label: 'All', empty: 'No transfers yet. One is made each time a department sends a work card’s bundles on.' },
]

/** The choices for the dropdowns, as GET /production/transfers/filters gives them. */
interface FilterChoices {
  stages: Array<{ id: string; name: string }>
  customers: Array<{ id: string; name: string }>
  styles: Array<{ id: string; code: string; name: string }>
  orders: Array<{ id: string; moNumber: string; open: boolean; customer: string | null }>
  units: Array<{ id: string; name: string }>
}

/** Every dropdown on the screen. Customer and order apply to both the job cards and the transfer cards. */
interface Filters {
  customerId: string
  moId: string
  // The job cards.
  stage: string
  needs: string
  styleId: string
  due: string
  // The transfer cards.
  fromOp: string
  toOp: string
  unit: string
  from: string
  to: string
}
const NO_FILTERS: Filters = { customerId: '', moId: '', stage: '', needs: '', styleId: '', due: '', fromOp: '', toOp: '', unit: '', from: '', to: '' }
const BOARD_KEYS = ['customerId', 'moId', 'stage', 'needs', 'styleId', 'due'] as const
const CARD_KEYS = ['customerId', 'moId', 'fromOp', 'toOp', 'unit', 'from', 'to'] as const
const NEEDS: Array<[string, string]> = [
  ['count', 'To count in'],
  ['send', 'Ready to send on'],
  ['check', 'To check'],
  ['outside', 'At an outside unit'],
  ['decide', 'Damaged or in rework'],
  ['short', 'Short, to settle'],
  ['cutting', 'Cutting to issue or receive'],
  ['goods', 'Ready for finished goods'],
  ['putRight', 'Sent past a stage'],
  ['none', 'Nothing waiting'],
]
const DUE: Array<[string, string]> = [
  ['late', 'Late'],
  ['week', 'Due in 7 days'],
  ['month', 'Due in 30 days'],
]
const pick = (f: Filters, keys: readonly (keyof Filters)[]) => Object.fromEntries(keys.filter((k) => f[k]).map((k) => [k, f[k]]))
const selectCls = 'form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-36 sm:px-3 sm:text-xs'

export function TransfersPanel({
  mode,
  link,
  refreshKey: outer,
  onMessage,
}: {
  /** board: the job cards, each with its route; cards: the transfer cards themselves, by what they need. */
  mode: 'board' | 'cards'
  /** What the page's address asks for: a list of cards (view) and a search (q) — a search result's link. */
  link: { view: string | null; q: string | null }
  /** Bumped by the page (a new transfer, Refresh): read everything again. */
  refreshKey: number
  onMessage: (message: string) => void
}) {
  const { rowsPerPage } = useAppSettings()
  const [rows, setRows] = useState<TransferRow[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Record<View, number> | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<TransferRow | null>(null)
  const [counting, setCounting] = useState<TransferRow | null>(null)
  /** The job card's sizes, when the card being counted in arrives at stitching on our floor. */
  const [countSizes, setCountSizes] = useState<Array<{ id: string; code: string }> | null>(null)
  const [settling, setSettling] = useState<TransferRow | null>(null)
  // Sent by mistake: the pieces go back to the department that sent them.
  const [takingBack, setTakingBack] = useState<TransferRow | null>(null)
  // A challan to a unit: its vehicle, transporter, lorry receipt and e-way bill, after it went.
  const [transport, setTransport] = useState<WithTransport | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [choices, setChoices] = useState<FilterChoices | null>(null)
  const setFilter = (k: keyof Filters, v: string) => setFilters((f) => ({ ...f, [k]: v }))
  // Each view's filters, as the query its list is read with.
  const boardFilters = pick(filters, BOARD_KEYS)
  const cardQuery = new URLSearchParams(pick(filters, CARD_KEYS)).toString()
  const anyFilter = (view === 'board' ? BOARD_KEYS : CARD_KEYS).some((k) => !!filters[k])

  useEffect(() => {
    let alive = true
    api
      .get<{ data: FilterChoices }>('/production/transfers/filters')
      .then((r) => alive && setChoices(r.data))
      .catch(() => {
        // The dropdowns stay empty; the lists still work.
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [debounced, view, cardQuery])

  const loadCounts = useCallback(async () => {
    try {
      const res = await api.get<{ data: Record<View, number> }>(`/production/transfers/counts${cardQuery ? `?${cardQuery}` : ''}`)
      setCounts(res.data)
    } catch {
      // The tabs still work without their numbers.
    }
    // outer: the page asked for everything again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardQuery, outer])

  const load = useCallback(async () => {
    if (!view || view === 'board') return
    const ticket = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(rowsPerPage), ...pick(filters, CARD_KEYS) })
      if (view !== 'all') qs.set('view', view)
      if (debounced) qs.set('q', debounced)
      const res = await api.get<Paginated<TransferRow>>(`/production/transfers?${qs}`)
      if (ticket !== latest.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
    } catch (err) {
      if (ticket === latest.current) setError(err instanceof ApiError ? err.message : 'Could not load the process transfers.')
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
    // The card filters come in through cardQuery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, rowsPerPage, view, debounced, cardQuery, outer])

  useEffect(() => {
    // The board, or the transfer cards — To count in first, unless a link asks for another list.
    const asked = link.view as View | null
    setView(mode === 'board' ? 'board' : asked && asked !== 'board' && VIEWS.some((v) => v.key === asked) ? asked : 'count')
    // A search result (the command palette) opens with its number already searched for — here too when the page is open.
    if (link.q) setSearch(link.q)
  }, [mode, link.view, link.q])
  // The tabs' numbers, read again whenever the card filters change.
  useEffect(() => {
    void loadCounts()
  }, [loadCounts])
  useEffect(() => {
    void load()
  }, [load])

  const saved = (m: string) => {
    setCounting(null)
    setSettling(null)
    setDetail(null)
    setTransport(null)
    onMessage(m)
    setRefreshKey((k) => k + 1)
    void load()
    void loadCounts()
  }
  const takeBack = async (t: TransferRow, reason: string) => {
    setBusy(true)
    try {
      const res = await api.post<{ message?: string }>(`/production/transfers/${t.id}/cancel`, { reason })
      setTakingBack(null)
      saved(res.message ?? 'Taken back.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take it back.')
      setTakingBack(null)
    } finally {
      setBusy(false)
    }
  }
  const print = (t: TransferRow) => window.open(`/print/transfer/${t.id}`, '_blank', 'noopener')
  /** Count in — at stitching on our floor with the job card's sizes, so pieces made as another size can go in with the count. */
  const countIn = async (t: TransferRow) => {
    const atStitching = t.toStep.kind === 'STITCHING' && !t.vendor && !!t.jobCard
    const sizes = atStitching ? ((await api.get<{ data: JobCardDetail }>(`/production/job-cards/${t.jobCard!.id}`).catch(() => null))?.data.line?.sizes ?? null) : null
    setCountSizes(sizes)
    setCounting(t)
  }

  /** The one thing a transfer needs next, as a button. */
  const actionOf = (t: TransferRow) => {
    if (!t.vendor && (t.status === 'DISPATCHED' || t.status === 'PARTLY_RECEIVED') && can('production', 'create')) {
      return (
        <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => void countIn(t)}>
          <ClipboardCheck size={14} /> Count in
        </button>
      )
    }
    if (t.status === 'DISCREPANCY' && can('production', 'edit')) {
      return (
        <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => setSettling(t)}>
          <Scale size={14} /> Settle
        </button>
      )
    }
    if (t.vendor && (t.status === 'DISPATCHED' || t.status === 'PARTLY_RECEIVED') && t.jobCard) {
      return (
        <a className="btn-secondary h-8 px-3 text-xs" href={sheetHref(t.jobCard.id, t.toStep.id)} title="Record what came back, on the stage's sheet">
          <ExternalLink size={14} /> Record return
        </a>
      )
    }
    return null
  }

  const current = VIEWS.find((v) => v.key === view) ?? VIEWS[0]
  return (
    <div className="space-y-4">
      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {/* Tabs: what needs doing first, then what is done; how many the list holds at the right, which
            leaves the row below to the search and its filters. */}
        {mode === 'cards' && (
          <div className="border-border flex items-end gap-2 border-b px-2 pt-2">
            <div className="flex min-w-0 gap-1 overflow-x-auto overflow-y-hidden" role="tablist" aria-label="Transfer cards">
              {VIEWS.filter((v) => v.key !== 'board').map((v) => {
                const on = v.key === view
                const n = counts?.[v.key]
                const urgent = (v.key === 'count' || v.key === 'short') && !!n
                return (
                  <button
                    key={v.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setView(v.key)}
                    className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm ${on ? 'border-primary text-primary font-semibold' : 'text-muted-foreground hover:text-foreground border-transparent'}`}
                  >
                    {v.label}
                    {n != null && (
                      <span
                        className={`rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${urgent ? (v.key === 'short' ? 'bg-destructive text-white' : 'bg-primary text-primary-foreground') : 'bg-secondary text-foreground'}`}
                      >
                        {n}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <span className="text-muted-foreground ml-auto shrink-0 pb-2.5 pr-2 text-xs tabular-nums">
              {total} {total === 1 ? 'transfer' : 'transfers'}
            </span>
          </div>
        )}

        {/* The search and the dropdown filters in one row (12 Nov 2026, asked for): the job cards' own
            filters, or the transfer cards' own; customer and order go with both. Narrower screens wrap
            them; a phone has the search, then the filters two to a line. */}
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <div className="bg-field border-field-edge flex h-8 w-full items-center gap-2 rounded-lg border px-3 sm:w-auto sm:min-w-[12rem] sm:max-w-sm sm:flex-1">
            <Search size={14} className="text-muted-foreground shrink-0" />
            <input
              className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
              placeholder={view === 'board' ? 'Work card, order, style, colour, customer…' : 'Transfer no., work card, order, bundle, unit…'}
              title={view === 'board' ? 'Search work card, order, style, colour or customer' : 'Search transfer no., work card, order, bundle, department or unit'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search"
              data-hotkey="search"
            />
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:contents">
            {view === 'board' ? (
              <>
                <SmartSelect className={selectCls} value={filters.stage} onChange={(e) => setFilter('stage', e.target.value)} aria-label="Filter by stage">
                  <option value="">All stages</option>
                  {choices?.stages.map((s) => (
                    <option key={s.id} value={s.id} data-sub="Pieces there now">
                      {s.name}
                    </option>
                  ))}
                </SmartSelect>
                <SmartSelect className={selectCls} value={filters.needs} onChange={(e) => setFilter('needs', e.target.value)} aria-label="Filter by what needs doing">
                  <option value="">Anything to do</option>
                  {NEEDS.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </SmartSelect>
              </>
            ) : (
              <>
                <SmartSelect className={selectCls} value={filters.fromOp} onChange={(e) => setFilter('fromOp', e.target.value)} aria-label="Filter by the stage it left">
                  <option value="">From any stage</option>
                  {choices?.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      From {s.name}
                    </option>
                  ))}
                </SmartSelect>
                <SmartSelect className={selectCls} value={filters.toOp} onChange={(e) => setFilter('toOp', e.target.value)} aria-label="Filter by the stage it went to">
                  <option value="">To any stage</option>
                  {choices?.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      To {s.name}
                    </option>
                  ))}
                </SmartSelect>
                <SmartSelect className={selectCls} value={filters.unit} onChange={(e) => setFilter('unit', e.target.value)} aria-label="Filter by outside unit">
                  <option value="">Floor &amp; outside</option>
                  <option value="none">Our floor only</option>
                  <option value="any">Any outside unit</option>
                  {choices?.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </SmartSelect>
              </>
            )}
            <SmartSelect className={selectCls} value={filters.customerId} onChange={(e) => setFilter('customerId', e.target.value)} aria-label="Filter by customer">
              <option value="">All customers</option>
              {choices?.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SmartSelect>
            <SmartSelect className={selectCls} value={filters.moId} onChange={(e) => setFilter('moId', e.target.value)} aria-label="Filter by order">
              <option value="">All orders</option>
              {choices?.orders
                .filter((o) => (view === 'board' ? o.open : true) && (!filters.customerId || o.customer === choices.customers.find((c) => c.id === filters.customerId)?.name))
                .map((o) => (
                  <option key={o.id} value={o.id} data-sub={[o.customer, o.open ? null : 'closed'].filter(Boolean).join(' · ') || undefined}>
                    {o.moNumber}
                  </option>
                ))}
            </SmartSelect>
            {view === 'board' ? (
              <>
                <SmartSelect className={selectCls} value={filters.styleId} onChange={(e) => setFilter('styleId', e.target.value)} aria-label="Filter by style">
                  <option value="">All styles</option>
                  {choices?.styles.map((s) => (
                    <option key={s.id} value={s.id} data-sub={s.name}>
                      {s.code}
                    </option>
                  ))}
                </SmartSelect>
                <SmartSelect className={selectCls} value={filters.due} onChange={(e) => setFilter('due', e.target.value)} aria-label="Filter by due date">
                  <option value="">Any due date</option>
                  {DUE.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </SmartSelect>
              </>
            ) : (
              <div className="col-span-2 flex items-center gap-1 sm:col-span-1">
                <input
                  type="date"
                  className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[11px] sm:w-[7.5rem] sm:flex-none sm:px-2 sm:text-xs"
                  value={filters.from}
                  max={filters.to || undefined}
                  onChange={(e) => setFilter('from', e.target.value)}
                  aria-label="Sent from"
                />
                <span className="text-muted-foreground text-xs">to</span>
                <input
                  type="date"
                  className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[11px] sm:w-[7.5rem] sm:flex-none sm:px-2 sm:text-xs"
                  value={filters.to}
                  min={filters.from || undefined}
                  onChange={(e) => setFilter('to', e.target.value)}
                  aria-label="Sent to"
                />
              </div>
            )}
            {anyFilter && (
              <button
                type="button"
                className="btn-ghost h-8 px-2 text-xs"
                onClick={() => setFilters((f) => ({ ...f, ...Object.fromEntries((view === 'board' ? BOARD_KEYS : CARD_KEYS).map((k) => [k, ''])) }))}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>

        {view === 'board' ? (
          <BoardView
            search={debounced}
            filters={boardFilters}
            refreshKey={refreshKey + outer}
            onSaved={(m) => {
              onMessage(m)
              void loadCounts()
            }}
          />
        ) : loading && !rows.length ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : !rows.length ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">{debounced || anyFilter ? 'No transfer matches that search and these filters.' : current.empty}</p>
        ) : (
          <>
            {/* Wide screens: a table laid out as the purchase lists are (24 Dec 2026, the owner: "all important fields in
                separate columns … like our other modules"), the status and the buttons pinned at the right edge. */}
            <div className="hidden md:block">
              <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={EASY_SIDEWAYS_BAR}>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th className="whitespace-nowrap">Transfer</th>
                    <th>Date</th>
                    <th className="whitespace-nowrap">Issued by</th>
                    <th className="whitespace-nowrap">Work card</th>
                    <th>MO</th>
                    <th>Customer</th>
                    <th>Style</th>
                    <th>Colour</th>
                    <th>From</th>
                    <th>To</th>
                    <th className="text-right">Sent</th>
                    <th className="text-right">Received</th>
                    <th className="text-right">Short</th>
                    <th className="border-border bg-secondary sticky z-10 border-l" style={{ right: TRANSFER_ACTIONS }}>
                      Status
                    </th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ width: TRANSFER_ACTIONS }} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t, i) => {
                    const st = transferStatus(t)
                    const sent = t.lines.reduce((s, l) => s + l.dispatchedQty, 0)
                    const got = t.lines.reduce((s, l) => s + l.receivedQty, 0)
                    const short = t.lines.reduce((s, l) => s + l.shortQty - l.settledQty, 0)
                    const customer = moCustomer(t.mo)
                    return (
                      <tr key={t.id} className={`cursor-pointer ${t.status === 'CANCELLED' ? 'opacity-60' : ''}`} onClick={() => setDetail(t)} data-row tabIndex={i === 0 ? 0 : -1}>
                        <td className="whitespace-nowrap">
                          <span className="teal-ink font-mono text-[12.5px] font-semibold">{t.transferNumber}</span>
                          <div className={tUnder}>
                            {pcs(sent)} pcs in {t.lines.length} {t.lines.length === 1 ? 'bundle' : 'bundles'}
                          </div>
                        </td>
                        <td className={`${tMain} whitespace-nowrap`}>{formatDate(t.dispatchDate)}</td>
                        <td className={`${tMain} whitespace-nowrap`}>{t.issuedBy ?? <span className="text-muted-foreground">—</span>}</td>
                        <td className="whitespace-nowrap">
                          <span className="text-foreground font-mono text-[12.5px]">{t.jobCard?.jobCardNumber ?? '—'}</span>
                        </td>
                        <td className="whitespace-nowrap">
                          <span className="text-foreground font-mono text-[12.5px]">{t.mo.moNumber}</span>
                          {t.mo.brand && (
                            <div className="mt-0.5">
                              <BrandTag brand={t.mo.brand} />
                            </div>
                          )}
                        </td>
                        <td>
                          <div className={`${tMain} max-w-[12rem] truncate`} title={customer ?? undefined}>
                            {customer ?? <span className="text-muted-foreground">For stock</span>}
                          </div>
                        </td>
                        <td className="text-foreground whitespace-nowrap font-mono text-[12.5px] font-semibold">{t.jobCard?.moLine.style.code ?? '—'}</td>
                        <td className={`${tMain} whitespace-nowrap`}>{t.jobCard?.moLine.color ?? '—'}</td>
                        <td className={`${tMain} whitespace-nowrap font-medium`}>{t.fromStep.name}</td>
                        <td className="whitespace-nowrap">
                          <div className={`${tMain} font-medium`}>{t.toStep.name}</div>
                          {t.vendor && <div className={tUnder}>at {t.vendor.name} (outside unit)</div>}
                          {t.vendor && t.status !== 'CANCELLED' && transportOf(t).eWayRequired && !transportOf(t).eWayBillNo && (
                            <div className="warn-text mt-0.5 text-[11px]">E-way bill needed: add its number</div>
                          )}
                          {!!t.passed?.length && <div className="warn-text mt-0.5 text-[11px]">Passed {t.passed.join(', ')}: take it back</div>}
                        </td>
                        <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">{pcs(sent)}</td>
                        <td className="text-right tabular-nums text-[13px] whitespace-nowrap">{got ? pcs(got) : <span className="text-muted-foreground">—</span>}</td>
                        <td className="text-right tabular-nums text-[13px] whitespace-nowrap">{short ? <span className="text-destructive font-semibold">{pcs(short)}</span> : <span className="text-muted-foreground">—</span>}</td>
                        <td className="border-border bg-card sticky z-10 whitespace-nowrap border-l" style={{ right: TRANSFER_ACTIONS }}>
                          <span className={st.cls}>{st.label}</span>
                        </td>
                        <td className="border-border bg-card sticky right-0 z-10 border-l" onClick={(e) => e.stopPropagation()}>
                          <span className="flex items-center justify-end gap-1">
                            {actionOf(t)}
                            <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => print(t)} aria-label={`Print ${t.transferNumber}`} title="Print the card">
                              <Printer size={14} />
                            </button>
                            {takesTransport(t) && (
                              <button
                                type="button"
                                className="btn-ghost h-8 px-2 text-xs"
                                onClick={() => setTransport(transportOf(t))}
                                aria-label={`Transport and e-way bill of ${t.transferNumber}`}
                                title="Transport & e-way bill"
                              >
                                <Truck size={14} />
                              </button>
                            )}
                            {can('production', 'edit') && mayTakeBack(t) && (t.passed?.length || (t.status === 'DISPATCHED' && !got)) && (
                              <button
                                type="button"
                                className={`h-8 px-2 text-xs ${t.passed?.length ? 'btn-secondary' : 'btn-ghost text-muted-foreground hover:text-destructive'}`}
                                onClick={() => setTakingBack(t)}
                                title="The pieces go back to the department that sent them"
                              >
                                <Undo2 size={14} /> Take back
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </ScrollableTable>
            </div>

            {/* Phones: a card each. */}
            <div className="divide-border/60 divide-y md:hidden">
              {rows.map((t, i) => {
                const st = transferStatus(t)
                const sent = t.lines.reduce((s, l) => s + l.dispatchedQty, 0)
                return (
                  <div key={t.id} className={`space-y-1.5 px-4 py-3 ${t.status === 'CANCELLED' ? 'opacity-60' : ''}`} onClick={() => setDetail(t)} data-row tabIndex={i === 0 ? 0 : -1}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold">{t.transferNumber}</span>
                      <span className={st.cls}>{st.label}</span>
                    </div>
                    <p className="flex flex-wrap items-center gap-1.5 text-sm">
                      <span className="font-medium">{t.fromStep.name}</span> <ArrowRight size={12} /> <span className="font-medium">{t.toStep.name}</span>
                      {t.vendor && <span className="text-muted-foreground text-xs">at {t.vendor.name}</span>}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {t.jobCard ? `${t.jobCard.jobCardNumber} · ${t.jobCard.moLine.style.code} ${t.jobCard.moLine.color}` : t.mo.moNumber} · {pcs(sent)} pcs · {formatDate(t.dispatchDate)}
                    </p>
                    {!!t.passed?.length && <p className="warn-text text-xs">Passed {t.passed.join(', ')}: take it back</p>}
                    <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      {actionOf(t)}
                      <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => print(t)}>
                        <Printer size={14} /> Print
                      </button>
                      {takesTransport(t) && (
                        <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => setTransport(transportOf(t))}>
                          <Truck size={14} /> Transport &amp; e-way bill
                        </button>
                      )}
                      {can('production', 'edit') && mayTakeBack(t) && (t.passed?.length || t.status === 'DISPATCHED') && (
                        <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => setTakingBack(t)}>
                          <Undo2 size={14} /> Take back
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
        {view !== 'board' && <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />}
      </div>

      {detail && (
        <TransferDetailDialog
          t={detail}
          onClose={() => setDetail(null)}
          onCountIn={() => {
            void countIn(detail)
            setDetail(null)
          }}
          onSettle={() => {
            setSettling(detail)
            setDetail(null)
          }}
          onTakeBack={() => {
            setTakingBack(detail)
            setDetail(null)
          }}
        />
      )}
      {counting && (
        <CountInDialog transfer={counting as unknown as FlowTransfer} moNumber={counting.mo.moNumber} moId={counting.mo.id} sizes={countSizes} onClose={() => setCounting(null)} onSaved={saved} />
      )}
      {settling && <SettleDialog transfer={settling as unknown as FlowTransfer} onClose={() => setSettling(null)} onSaved={saved} />}
      {transport && (
        <TransportDialog
          challanNumber={transport.transferNumber}
          eWayNote={transport.eWayReason ?? null}
          initial={{
            vehicleNo: transport.vehicleNo ?? null,
            transporter: transport.transporter ?? null,
            lrNumber: transport.lrNumber ?? null,
            lrDate: transport.lrDate ?? null,
            eWayBillNo: transport.eWayBillNo ?? null,
            eWayBillDate: transport.eWayBillDate ?? null,
          }}
          saveUrl={`/production/transfers/${transport.id}/transport`}
          onClose={() => setTransport(null)}
          onSaved={saved}
        />
      )}
      {takingBack && (
        <ReasonDialog
          title={`Take back ${takingBack.transferNumber}?`}
          description={`The pieces go back to ${takingBack.fromStep.name}, as if never sent${
            takingBack.lines.some((l) => l.receivedQty > 0) ? `; the count-in at ${takingBack.toStep.name} is undone first, refused if ${takingBack.toStep.name} has already worked on them` : ''
          }. From there, send them on to the next stage in order.`}
          confirmLabel="Take it back"
          danger
          busy={busy}
          onCancel={() => setTakingBack(null)}
          onConfirm={(reason) => void takeBack(takingBack, reason)}
        />
      )}
    </div>
  )
}
