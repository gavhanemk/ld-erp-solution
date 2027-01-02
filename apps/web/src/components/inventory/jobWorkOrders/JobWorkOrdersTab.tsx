'use client'

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  AlertTriangle,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  Factory,
  History,
  Loader2,
  Pencil,
  Printer,
  Search,
  Send,
  Truck,
  X,
} from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { Pagination } from '@/components/tables/Pagination'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { RowPanel } from '@/components/tables/RowPanel'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { KpiTile, TONE } from '@/components/dashboard/DashKit'
import { JobWorkOrderDialog } from './JobWorkOrderDialog'
import { SendJobWorkDialog } from '../JobWorkDialogs'
import { PERIODS, periodRange } from './periods'
import { OldOrdersPanel, useOldOrders } from './OldOrders'
import { ORDER_STATUS, itemLabel, qty, rateText, type JobWorkOrder, type OrderFigures, type OrdersList } from './orderTypes'

/*
 * The Orders tab of Job Work Out (docs/15 §8.2), laid out as Job Work In
 * (owner, 15 Dec 2026): the search, the period and the filters; four tiles;
 * one row per order — its job worker, process, what it is for, its items and
 * what went out, came back and is still out, by unit — and, opened, what goes
 * out on it line by line. Store orders and, since Phase 5, the Production
 * Floor's (marked Floor, R58). Every figure is R17's, as in the reports.
 */

/** The sideways bar, easy to find and grab, as on Goods Receipt — kept in view by `fitScreen` instead of sitting under the fold. */
const EASY_SIDEWAYS_BAR = '[&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar-track]:bg-secondary [&::-webkit-scrollbar-track]:rounded-full'
/** Room kept under the table for the page numbers. */
const TABLE_FOOT_ROOM = 72

type FilterKey = 'status' | 'worker' | 'process' | 'source'

const STATUS_CHOICES: FilterChoice[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'RELEASED', label: 'Released' },
  { value: 'IN_PROGRESS', label: 'At job worker' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'SHORT_CLOSED', label: 'Short-closed' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'CANCELLED', label: 'Cancelled' },
]
const SOURCE_CHOICES: FilterChoice[] = [
  { value: 'STORE', label: 'From a store' },
  { value: 'FLOOR', label: 'Production Floor' },
]
const FILTER_LABELS: Record<FilterKey, string> = { status: 'Status', worker: 'Job worker', process: 'Process', source: 'Store or floor' }
const LIVE = ['RELEASED', 'IN_PROGRESS', 'OPEN']
const PAGE = 25
const COLS_WITH_RATE = 15

/** A day as India counts it (YYYY-MM-DD): a due date stored at midnight IST is the day before in UTC. */
const istDay = (d: Date | string = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** A store order's lines added up by unit: what was planned, went out, came back and is still out. */
function byUnit(o: JobWorkOrder) {
  const out = new Map<string, { unit: string; planned: number; sent: number; received: number; pending: number }>()
  for (const l of o.lines) {
    const unit = l.inputItem.uom?.symbol ?? ''
    const t = out.get(unit) ?? { unit, planned: 0, sent: 0, received: 0, pending: 0 }
    t.planned += l.plannedQty
    t.sent += l.figures?.sent ?? l.sentQty
    t.received += l.figures?.received ?? 0
    t.pending += l.figures?.pending ?? 0
    out.set(unit, t)
  }
  return [...out.values()]
}

const dash = <span className="text-muted-foreground">—</span>

/** `moId`: only that MO's orders (its Job work tab's Job Work Out button, owner 2 Jan 2027). */
export function JobWorkOrdersTab({ moId }: { moId?: string | null } = {}) {
  // Part F (owner, 2 Jan 2027): the orders from before Part A still to fill in, and how many are left.
  const old = useOldOrders()
  const [showOld, setShowOld] = useState(false)
  const [list, setList] = useState<OrdersList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [preset, setPreset] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [picked, setPicked] = useState<Partial<Record<FilterKey, string[]>>>({})
  const [due, setDue] = useState<'' | 'past'>('')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)
  const [editing, setEditing] = useState<JobWorkOrder | null>(null)
  const [releasing, setReleasing] = useState<string | null>(null)
  const [sending, setSending] = useState<JobWorkOrder | null>(null)
  const seesMoney = can('purchase', 'view')
  const mayEdit = can('inventory', 'edit')
  const maySend = can('inventory', 'create')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const params = new URLSearchParams({ page: String(page), limit: String(PAGE) })
    if (search.trim()) params.set('q', search.trim())
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const csv = (k: FilterKey) => (picked[k] ?? []).join(',')
    if (csv('status')) params.set('status', csv('status'))
    if (csv('worker')) params.set('jobWorkerId', csv('worker'))
    if (csv('process')) params.set('operationId', csv('process'))
    if (csv('source')) params.set('source', csv('source'))
    if (due) params.set('due', due)
    if (moId) params.set('moId', moId)
    try {
      setList(await api.get<OrdersList>(`/inventory/job-work/orders?${params.toString()}`, { fresh: true }))
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the orders.'))
    } finally {
      setLoading(false)
    }
  }, [page, search, from, to, picked, due, moId])

  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 250 : 0)
    return () => clearTimeout(t)
  }, [load, search])

  /* ── the filters ── */
  const setFilter = (key: FilterKey, next: string[]) => {
    setPicked((p) => ({ ...p, [key]: next }))
    setPage(1)
  }
  const isSet = (key: FilterKey, values: string[]) => {
    const now = picked[key] ?? []
    return now.length === values.length && values.every((v) => now.includes(v))
  }
  const toggleTo = (key: FilterKey, values: string[]) => {
    setDue('')
    setPicked(isSet(key, values) ? {} : { [key]: values })
    setPage(1)
  }
  const pickPreset = (key: string) => {
    setPreset(key)
    if (key === 'custom') return
    const r = periodRange(key)
    setFrom(r.from)
    setTo(r.to)
    setPage(1)
  }
  const clearAll = () => {
    setSearch('')
    setPicked({})
    setDue('')
    pickPreset('all')
  }
  const choicesFor = (key: FilterKey): FilterChoice[] | undefined =>
    key === 'status' ? STATUS_CHOICES : key === 'source' ? SOURCE_CHOICES : key === 'worker' ? list?.facets.jobWorkers : list?.facets.processes
  const chips = useMemo(
    () =>
      (Object.keys(picked) as FilterKey[]).flatMap((key) =>
        (picked[key] ?? []).map((value) => ({
          key,
          value,
          text: `${FILTER_LABELS[key]}: ${choicesFor(key)?.find((c) => c.value === value)?.label ?? value}`,
        })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [picked, list?.facets],
  )
  const narrowed = Boolean(search.trim() || from || to || chips.length || due)

  /* ── the actions ── */
  const release = async (o: JobWorkOrder) => {
    setReleasing(o.id)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/inventory/job-work/orders/${o.id}/release`, {})
      setMessage(res.message)
      void load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setReleasing(null)
    }
  }

  const actions = (o: JobWorkOrder): RowAction[] =>
    o.source === 'FLOOR'
      ? [
          { key: 'open', label: 'Open', icon: <ExternalLink size={14} />, href: `/inventory/job-work/orders/${o.id}` },
          ...(o.floorLink ? [{ key: 'floor', label: 'On the Production Floor', icon: <Factory size={14} />, href: o.floorLink }] : []),
        ]
      : [
          { key: 'open', label: 'Open', icon: <ExternalLink size={14} />, href: `/inventory/job-work/orders/${o.id}` },
          ...(o.status === 'DRAFT' && mayEdit
            ? [
                { key: 'edit', label: 'Change', icon: <Pencil size={14} />, onClick: () => setEditing(o) },
                { key: 'release', label: 'Release', icon: <CheckCircle2 size={14} />, onClick: () => void release(o) },
              ]
            : []),
          ...((o.status === 'RELEASED' || o.status === 'IN_PROGRESS') && maySend
            ? [{ key: 'send', label: 'Send out', icon: <Send size={14} />, onClick: () => setSending(o) }]
            : []),
          { key: 'print', label: 'Print order', icon: <Printer size={14} />, href: `/print/job-work-order/${o.id}`, newTab: true },
        ]

  const rows = list?.data ?? []
  const summary = list?.summary
  const today = istDay()
  const cols = seesMoney ? COLS_WITH_RATE : COLS_WITH_RATE - 1

  const filterBar = (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            placeholder="Search order, job worker, process, item, MO..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            aria-label="Search orders"
            data-hotkey="search"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-muted-foreground">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex h-10 items-center gap-1 rounded-lg border border-border bg-secondary px-2">
          <CalendarDays size={14} className="shrink-0 text-muted-foreground" />
          <input
            type="date"
            className="w-[118px] bg-transparent text-sm text-foreground outline-none"
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value)
              setPreset('custom')
              setPage(1)
            }}
            aria-label="From"
            title="Created from"
          />
          <span className="text-xs text-muted-foreground">to</span>
          <input
            type="date"
            className="w-[118px] bg-transparent text-sm text-foreground outline-none"
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value)
              setPreset('custom')
              setPage(1)
            }}
            aria-label="To"
            title="Created up to"
          />
        </div>
        <SmartSelect
          className="h-10 cursor-pointer rounded-lg border border-border bg-secondary px-2 text-sm text-foreground outline-none"
          value={preset}
          onChange={(e) => pickPreset(e.target.value)}
          aria-label="Period"
        >
          {PERIODS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </SmartSelect>
        {(Object.keys(FILTER_LABELS) as FilterKey[]).map((key) => (
          <FilterMenu key={key} label={FILTER_LABELS[key]} choices={choicesFor(key)} selected={picked[key] ?? []} onChange={(next) => setFilter(key, next)} />
        ))}
        {loading && <Loader2 size={15} className="animate-spin text-muted-foreground" />}
      </div>
      {narrowed && (
        <div className="flex flex-wrap items-center gap-1.5">
          {due && (
            <button
              type="button"
              onClick={() => setDue('')}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
            >
              Past due date <X size={11} />
            </button>
          )}
          {chips.map((c) => (
            <button
              key={`${c.key}-${c.value}`}
              type="button"
              onClick={() => setFilter(c.key, (picked[c.key] ?? []).filter((v) => v !== c.value))}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
            >
              {c.text} <X size={11} />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="text-xs text-teal-500 hover:underline">
            Clear all
          </button>
          <span className="ml-auto text-xs text-muted-foreground">
            {summary?.orders ?? 0} {summary?.orders === 1 ? 'order' : 'orders'}
          </span>
        </div>
      )}
    </div>
  )

  /** A figure stacked by unit, one line each — never one mixed total. */
  const stack = (totals: ReturnType<typeof byUnit>, cell: (t: ReturnType<typeof byUnit>[number]) => ReactNode) => (
    <div className="space-y-0.5">
      {totals.map((t) => (
        <div key={t.unit} className="whitespace-nowrap">
          {cell(t)}
        </div>
      ))}
    </div>
  )
  const withUnit = (n: number, unit: string, strong = false) => (
    <>
      {qty(n)} <span className={`text-xs ${strong ? 'font-normal text-muted-foreground' : ''}`}>{unit}</span>
    </>
  )

  const floorRow = (f: OrderFigures | null | undefined, pick: (f: OrderFigures) => number, strong = false) =>
    f ? <span className="whitespace-nowrap">{withUnit(pick(f), 'pcs', strong)}</span> : dash

  return (
    <div className="space-y-3">
      {/* The search, the period and the dropdowns. Raised so an open dropdown lies over the tiles. */}
      <div className="glass-card relative z-30 p-0">{filterBar}</div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile
          compact
          icon={ClipboardList}
          tone={TONE.teal}
          label="Orders"
          value={String(summary?.orders ?? '—')}
          sub={`${summary?.jobWorkers ?? 0} ${summary?.jobWorkers === 1 ? 'job worker' : 'job workers'}${narrowed ? ' · click to show all' : ''}`}
          onClick={clearAll}
          title="Clear every filter"
        />
        <KpiTile
          compact
          icon={Truck}
          tone={TONE.blue}
          label="At job worker"
          value={String(summary?.atJobWorker ?? '—')}
          sub={isSet('status', ['IN_PROGRESS']) ? 'showing only these · click to show all' : 'goods out with them now'}
          onClick={() => toggleTo('status', ['IN_PROGRESS'])}
          active={isSet('status', ['IN_PROGRESS'])}
        />
        <KpiTile
          compact
          icon={AlertTriangle}
          tone={TONE.rose}
          label="Past due date"
          value={String(summary?.pastDue ?? '—')}
          valueClass={summary?.pastDue ? 'text-red-500' : 'text-foreground'}
          sub={due ? 'showing only these · click to show all' : 'due back before today, not closed'}
          onClick={() => {
            setPicked({})
            setDue(due ? '' : 'past')
            setPage(1)
          }}
          active={due === 'past'}
        />
        <KpiTile
          compact
          icon={History}
          tone={TONE.amber}
          label="Old orders to fill in"
          value={String(old.data?.count ?? '—')}
          valueClass={old.data?.count ? 'text-amber-600' : 'text-foreground'}
          sub={showOld ? 'showing the list · click to hide' : old.data?.count ? 'before the new Receive screen goes live' : 'none left'}
          onClick={() => setShowOld((v) => !v)}
          active={showOld}
          title="Orders made before What must come back: fill each in, or close it"
        />
      </div>

      {old.data && (showOld || old.data.count > 0) && (showOld ? (
        <OldOrdersPanel
          data={old.data}
          onChanged={(msg) => {
            setMessage(msg)
            void old.reload()
            void load()
          }}
        />
      ) : (
        <button type="button" onClick={() => setShowOld(true)} className="flex w-full items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-left text-sm" data-jwo-old-banner>
          <History size={15} className="shrink-0 text-amber-600" />
          <span className="flex-1">
            {old.data.count} old {old.data.count === 1 ? 'order does' : 'orders do'} not say what must come back yet. Fill {old.data.count === 1 ? 'it' : 'each'} in, or close {old.data.count === 1 ? 'it' : 'those'} really finished.
          </span>
          <span className="text-primary font-semibold">Show</span>
        </button>
      ))}

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="flex-1 text-sm text-red-400">{error}</p>
          <button type="button" onClick={() => setError(null)} className="text-red-400" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      {message && (
        <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-400" />
          <p className="flex-1 text-sm">{message}</p>
          <button type="button" onClick={() => setMessage(null)} className="text-muted-foreground" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {loading && !list ? (
          <p className="px-4 py-8 text-sm text-muted-foreground">Loading...</p>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">
              {narrowed ? 'No order matches that.' : 'No job work orders yet. Press Send out: its order is made with the challan.'}
            </p>
          </div>
        ) : (
          <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {/* A size container, so "What goes out" can be exactly as wide as the list on screen (100cqw). */}
            <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`[container-type:inline-size] ${EASY_SIDEWAYS_BAR}`}>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th style={{ width: 30 }} />
                    <th className="whitespace-nowrap">Order No</th>
                    <th className="whitespace-nowrap">Order Date</th>
                    <th className="whitespace-nowrap">Job Worker</th>
                    <th className="whitespace-nowrap">Process</th>
                    <th className="whitespace-nowrap">Purpose</th>
                    <th className="whitespace-nowrap">Items</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Planned</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Sent</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Received</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Still Out</th>
                    {seesMoney && <th className="whitespace-nowrap">Rate</th>}
                    <th className="whitespace-nowrap">Due Back</th>
                    <th className="whitespace-nowrap">Status</th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o, i) => {
                    const s = ORDER_STATUS[o.status]
                    const expanded = openId === o.id
                    const toggle = () => setOpenId(expanded ? null : o.id)
                    const floor = o.source === 'FLOOR'
                    const totals = byUnit(o)
                    const late = !!o.expectedBy && LIVE.includes(o.status) && istDay(o.expectedBy) < today
                    const names = o.lines.map((l) => itemLabel(l.inputItem))
                    return (
                      <Fragment key={o.id}>
                        <tr className={o.status === 'CANCELLED' ? 'opacity-60' : undefined} data-row tabIndex={i === 0 ? 0 : -1}>
                          <td>
                            <button
                              type="button"
                              className="btn-ghost p-1"
                              onClick={toggle}
                              aria-label={`${expanded ? 'Hide' : 'Show'} what goes out on ${o.orderNumber}`}
                              aria-expanded={expanded}
                              data-row-open
                            >
                              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          </td>
                          <td className="whitespace-nowrap font-mono text-xs font-semibold text-teal-400">
                            <Link href={`/inventory/job-work/orders/${o.id}`} className="hover:underline">
                              {o.orderNumber}
                            </Link>
                            {floor && (
                              <span className="badge-info ml-1.5 font-sans text-[10px] font-medium" title="The Production Floor's: its bundles go out and come back on the floor">
                                Floor
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap text-xs" title={`Created by ${o.createdBy.name}`}>
                            {formatDate(o.createdAt)}
                          </td>
                          <td className="whitespace-nowrap text-sm">{o.jobWorker.name}</td>
                          <td className="whitespace-nowrap text-sm">{o.process?.name ?? dash}</td>
                          <td className="whitespace-nowrap text-xs" title={o.so?.customer ? `For ${o.so.customer}` : undefined}>
                            {o.mo?.moNumber ?? o.so?.soNumber ?? <span className="text-muted-foreground">Stock</span>}
                          </td>
                          <td className="min-w-[180px]">
                            <button type="button" className="block w-full text-left hover:text-teal-400" onClick={toggle} title={floor ? undefined : names.join('\n')}>
                              <div className="max-w-[220px] truncate text-sm font-medium">{floor ? `Bundles${o.step ? ` for ${o.step.name}` : ''}` : names.join(', ') || '—'}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {floor ? 'on the Production Floor' : `${o.lines.length} ${o.lines.length === 1 ? 'item' : 'items'}`}
                              </div>
                            </button>
                          </td>
                          <td className="text-right tabular-nums text-muted-foreground">{floor ? dash : stack(totals, (t) => withUnit(t.planned, t.unit))}</td>
                          <td className="text-right tabular-nums">{floor ? floorRow(o.floorFigures, (f) => f.sent) : stack(totals, (t) => withUnit(t.sent, t.unit, true))}</td>
                          <td className="text-right tabular-nums">{floor ? floorRow(o.floorFigures, (f) => f.received) : stack(totals, (t) => withUnit(t.received, t.unit, true))}</td>
                          <td className="text-right font-semibold tabular-nums">
                            {floor
                              ? floorRow(o.floorFigures, (f) => f.pending, true)
                              : totals.some((t) => t.pending > 0.0005)
                                ? stack(totals, (t) => (t.pending > 0.0005 ? withUnit(t.pending, t.unit, true) : dash))
                                : dash}
                          </td>
                          {seesMoney && (
                            <td className="whitespace-nowrap text-sm">{o.needsRate ? <span className="badge-warning">No rate</span> : (rateText(o.rate, o.rateBasis) ?? dash)}</td>
                          )}
                          <td className={`whitespace-nowrap text-xs ${late ? 'font-medium text-red-500' : ''}`} title={late ? 'Past its due back date' : undefined}>
                            {o.expectedBy ? formatDate(o.expectedBy) : dash}
                          </td>
                          <td className="whitespace-nowrap">
                            <span className={s.cls} title={o.status === 'CANCELLED' ? (o.cancelReason ?? undefined) : undefined}>
                              {s.label}
                            </span>
                            {releasing === o.id && <Loader2 size={13} className="ml-1 inline animate-spin text-muted-foreground" />}
                          </td>
                          <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                            <ActionMenu label={`Actions for ${o.orderNumber}`} items={actions(o)} />
                          </td>
                        </tr>

                        {expanded && (
                          <tr>
                            <td colSpan={cols} className="bg-secondary/40 !p-0">
                              <div className="sticky left-0 px-2 pb-2" style={{ width: '100cqw' }}>
                                {floor ? (
                                  <RowPanel icon={Factory} title="Bundles on the Production Floor" note={`${o.orderNumber}${o.step ? ` · ${o.step.name}` : ''}${o.mo ? ` · ${o.mo.moNumber}` : ''}`}>
                                    <table className="subtable subtable-grid w-full">
                                      <thead className="sticky top-0 z-10">
                                        <tr>
                                          <th>Step</th>
                                          <th className="text-right">Sent</th>
                                          <th className="text-right">Received</th>
                                          <th className="text-right">Process loss</th>
                                          <th className="text-right">Lost</th>
                                          <th className="text-right">Still out</th>
                                          <th>Unit</th>
                                          <th />
                                        </tr>
                                      </thead>
                                      <tbody>
                                        <tr>
                                          <td className="whitespace-nowrap font-medium">{o.step?.name ?? '—'}</td>
                                          <td className="text-right tabular-nums">{o.floorFigures ? qty(o.floorFigures.sent) : '—'}</td>
                                          <td className="text-right tabular-nums">{o.floorFigures ? qty(o.floorFigures.received) : '—'}</td>
                                          <td className="text-right tabular-nums">{o.floorFigures?.processLoss ? qty(o.floorFigures.processLoss) : dash}</td>
                                          <td className="text-right tabular-nums">{o.floorFigures?.lost ? <span className="text-red-500">{qty(o.floorFigures.lost)}</span> : dash}</td>
                                          <td className="text-right font-semibold tabular-nums">{o.floorFigures ? qty(o.floorFigures.pending) : '—'}</td>
                                          <td className="text-muted-foreground">pcs</td>
                                          <td className="whitespace-nowrap text-right">
                                            {o.floorLink && (
                                              <Link href={o.floorLink} className="text-xs text-teal-500 hover:underline">
                                                On the Production Floor
                                              </Link>
                                            )}
                                          </td>
                                        </tr>
                                      </tbody>
                                    </table>
                                  </RowPanel>
                                ) : (
                                  <RowPanel
                                    icon={Boxes}
                                    title="What goes out"
                                    note={`${o.lines.length} ${o.lines.length === 1 ? 'item' : 'items'} on ${o.orderNumber}${o.process ? ` · ${o.process.name}` : ''} · loss allowed ${qty(o.lossNormPct)}%${o.inspectionRequired ? ' · inspected' : ''}`}
                                  >
                                    <table className="subtable subtable-grid w-full">
                                      <thead className="sticky top-0 z-10">
                                        <tr>
                                          <th className="text-right">#</th>
                                          <th>Code</th>
                                          <th>Item</th>
                                          <th>Size</th>
                                          <th>Whose stock</th>
                                          <th className="text-right">Planned</th>
                                          <th className="text-right">Sent</th>
                                          <th className="text-right">To send</th>
                                          <th className="text-right">Received</th>
                                          <th className="text-right">Process loss</th>
                                          <th className="text-right">Lost</th>
                                          <th className="text-right">Still out</th>
                                          <th>Unit</th>
                                          <th>Comes back as</th>
                                          <th>Note</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {o.lines.map((l, k) => {
                                          const f = l.figures
                                          const same = l.outputItem.id === l.inputItem.id && (l.outputSize?.id ?? null) === (l.inputSize?.id ?? null)
                                          return (
                                            <tr key={l.id}>
                                              <td className="text-right tabular-nums text-muted-foreground">{k + 1}</td>
                                              <td className="whitespace-nowrap font-mono text-xs text-teal-500">{l.inputItem.code}</td>
                                              <td className="min-w-[160px]">
                                                <Link href={`/inventory/stock/${l.inputItem.id}`} className="font-medium text-foreground hover:text-teal-400">
                                                  {itemLabel(l.inputItem)}
                                                </Link>
                                              </td>
                                              <td className="whitespace-nowrap">{l.inputSize?.code ?? dash}</td>
                                              <td className="whitespace-nowrap">{l.ownership === 'CUSTOMER_OWNED' ? (l.ownerCustomer?.name ?? 'Customer') : 'Ours'}</td>
                                              <td className="text-right tabular-nums text-muted-foreground">{qty(l.plannedQty)}</td>
                                              <td className="text-right tabular-nums">{qty(f?.sent ?? l.sentQty)}</td>
                                              <td className="text-right tabular-nums">{l.toSendQty > 0.0005 ? qty(l.toSendQty) : dash}</td>
                                              <td className="text-right tabular-nums">{f?.received ? qty(f.received) : dash}</td>
                                              <td className="text-right tabular-nums">{f?.processLoss ? qty(f.processLoss) : dash}</td>
                                              <td className="text-right tabular-nums">{f?.lost ? <span className="text-red-500">{qty(f.lost)}</span> : dash}</td>
                                              <td className="text-right font-semibold tabular-nums">{f?.pending ? qty(f.pending) : dash}</td>
                                              <td className="text-muted-foreground">{l.inputItem.uom?.symbol ?? ''}</td>
                                              <td className="whitespace-nowrap">
                                                {same ? <span className="text-muted-foreground">Same item</span> : `${itemLabel(l.outputItem)}${l.outputSize ? ` · ${l.outputSize.code}` : ''}`}
                                              </td>
                                              <td className="max-w-[180px] truncate text-muted-foreground" title={l.notes ?? undefined}>
                                                {l.notes ?? '—'}
                                              </td>
                                            </tr>
                                          )
                                        })}
                                      </tbody>
                                    </table>
                                  </RowPanel>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </ScrollableTable>
          </div>
        )}
      </div>
      {(list?.pagination.totalPages ?? 1) > 1 && <Pagination page={page} pages={list?.pagination.totalPages ?? 1} onPageChange={setPage} busy={loading} />}

      {sending && (
        <SendJobWorkDialog
          orderId={sending.id}
          onClose={() => setSending(null)}
          onSaved={(msg) => {
            setSending(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {/* An order made before planning was taken away, still a draft: changed here. */}
      {editing && (
        <JobWorkOrderDialog
          order={editing}
          onClose={() => setEditing(null)}
          onSaved={(_saved, msg) => {
            setEditing(null)
            setMessage(msg)
            void load()
          }}
        />
      )}
    </div>
  )
}
