'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Factory,
  History,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Route,
  Search,
  Share2,
  Trash2,
  Unlock,
  X,
} from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn, formatDate } from '@/lib/utils'
import { useAppSettings } from '@/lib/appSettings'
import type { Routing } from '@/components/masters/RoutingFormDialog'
import { KpiTile, TONE } from '@/components/dashboard/DashKit'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { RowPanel } from '@/components/tables/RowPanel'
import { Pagination } from '@/components/tables/Pagination'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { DeletedRoutings } from './DeletedRoutings'

/**
 * Masters → Routings, style by style: four small counts on top (each
 * narrows the list), and one row — or, switched to cards, one block — a
 * style: the routing new orders take, its status, its steps, and where its
 * orders stand.
 *
 * Opened, a style shows three things underneath: the steps of the routing in
 * use, every routing the style has ever had (so an old, stopped one is still
 * there to look at), and every order it has made — on whichever routing, or
 * waiting for one. The table and the cards open the same three panels; cards
 * stack them instead of sitting two across, since a card is narrower than
 * the table's own row.
 *
 * Read from GET /masters/routings/by-style. Editing, locking, stopping and
 * deleting are the same calls the "All routings" tab makes.
 */

type Applies = 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY'
type Show = 'ALL' | 'OWN' | 'SHARED' | 'NONE' | 'ON_ORDERS'
type View = 'table' | 'cards'

interface StyleRouting {
  id: string
  code: string
  name: string
  version: number
  applies: Applies
  category: string | null
  otherStyle: string | null
  isActive: boolean
  isLocked: boolean
  fabric: string | null
  /** The fabric's "Design No: 1164 · Colour: Navy": which of several same-name fabrics. '' when it has neither. */
  fabricShade?: string
  steps: Array<{ sequence: number; name: string; isQcStep: boolean; execution: string; skip: string }>
  updatedAt: string
  updatedBy: string | null
  boms: number
  takesNew: boolean
}

interface StyleOrder {
  lineId: string
  moId: string
  moNumber: string
  status: string
  open: boolean
  color: string
  planned: number
  staged: boolean
  done: number
  total: number
  at: string | null
  routingId: string | null
  routingVersion: number | null
  so: { soNumber: string; customer: string } | null
}

interface StyleGroup {
  style: { id: string; code: string; name: string; category: string | null; brandType: string }
  kind: 'OWN' | 'SHARED' | 'NONE'
  routings: StyleRouting[]
  orders: StyleOrder[]
}

interface ListResponse {
  data: StyleGroup[]
  counts: Record<Show, number>
  pagination: { total: number; pages: number }
}

/** What's worked out once from a style's raw routings and orders, read alike by the table row and the card. */
interface StyleView {
  /** The one new orders take first, then the rest, newest version first. */
  routings: StyleRouting[]
  primary: StyleRouting | null
  status: { badge: string; label: string; sub: string }
  chain: string[]
  preview: string
  where: string | null
  lastChanged: StyleRouting | null
  hasDetail: boolean
  ordersByRouting: Map<string, StyleOrder[]>
  routingsById: Map<string, StyleRouting>
}

/** What can be done to one of a style's routings — the summary row's handlers, shared by both views. */
interface RoutingHandlers {
  onEdit: (id: string) => void
  onToggleLock: (r: StyleRouting) => void
  onToggleActive: (r: StyleRouting) => void
  onDelete: (r: StyleRouting) => void
}

const SHOW_LABEL: Record<Show, string> = {
  ALL: 'All styles',
  OWN: 'With their own routing',
  SHARED: 'Following a shared routing',
  NONE: 'With no routing',
  ON_ORDERS: 'With orders in work',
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

/** Columns: the toggle, Style, Routing, Status, Steps, Orders, Where the work is, Last changed, Actions. */
const COLS = 9
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "Shared by every Shirt style" — whom a routing is for, when it is not made for the style it sits beside. */
function sharedText(r: StyleRouting) {
  if (r.otherStyle) return `Made for ${r.otherStyle}`
  if (r.applies === 'ASSIGNED') return `Chosen for this style${r.category ? ` — the ${r.category} routing` : ''}`
  if (r.applies === 'CATEGORY') return `Shared by every ${r.category} style`
  if (r.applies === 'ANY') return 'Shared by any style'
  return null
}

/** Where one order is on its own route, in a few words. */
function whereText(o: StyleOrder) {
  if (o.status === 'CLOSED') return 'Closed'
  if (!o.staged) return o.status === 'COMPLETED' ? 'Completed without steps' : 'Steps not loaded yet'
  if (o.total > 0 && o.done === o.total) return 'Through every step'
  return o.at ? `At ${o.at} · ${o.done} of ${o.total} done` : `${o.done} of ${o.total} done`
}

/**
 * Each running order once, where its slowest colour is: an order with two
 * colours at Stitching and Fusing is at Fusing.
 */
function runningOrders(orders: StyleOrder[]) {
  const behind = (o: StyleOrder) => (o.staged ? o.done : -1)
  const by = new Map<string, StyleOrder>()
  for (const o of orders) {
    if (!o.open) continue
    const seen = by.get(o.moId)
    if (!seen || behind(o) < behind(seen)) by.set(o.moId, o)
  }
  return [...by.values()]
}

/** The orders running on a style, put together: "2 at Stitching, 1 steps not loaded". */
function whereSummary(orders: StyleOrder[]) {
  const running = runningOrders(orders)
  if (!running.length) return null
  if (running.length === 1) return `${running[0].moNumber}: ${whereText(running[0])}`
  const by = new Map<string, number>()
  for (const o of running) {
    const k = !o.staged ? 'steps not loaded' : o.total > 0 && o.done === o.total ? 'through every step' : o.at ? `at ${o.at}` : 'started'
    by.set(k, (by.get(k) ?? 0) + 1)
  }
  return [...by.entries()].map(([k, n]) => `${n} ${k}`).join(', ')
}

/** Manufacturing orders, counted once each: an order with two colours of a style is one order. */
const moCount = (orders: StyleOrder[]) => new Set(orders.map((o) => o.moId)).size
const moNumbers = (orders: StyleOrder[]) => [...new Set(orders.map((o) => o.moNumber))]

/** What a routing is to its style, as one badge and a few words under it. */
function statusOf(r: StyleRouting, orders: StyleOrder[]) {
  if (!r.isActive) return { badge: 'badge-neutral', label: 'Stopped', sub: orders.length ? 'kept for its orders' : 'not offered' }
  if (r.takesNew) return { badge: 'badge-success', label: 'In use', sub: 'new orders take this' }
  return { badge: 'badge-info', label: 'Spare', sub: 'new orders take another' }
}

/** What a whole style is doing, for the summary: one badge, from its routings. */
function styleStatus(routings: StyleRouting[]): { badge: string; label: string; sub: string } {
  if (!routings.length) return { badge: 'badge-warning', label: 'No routing', sub: 'needs one' }
  if (routings.some((r) => r.isActive && r.takesNew)) return { badge: 'badge-success', label: 'In use', sub: 'new orders take this' }
  return { badge: 'badge-warning', label: 'No active routing', sub: 'every routing here is stopped' }
}

/** What's worked out once from a style's raw routings and orders: the table row and the card both start here. */
function deriveStyle(g: StyleGroup): StyleView {
  const routings = [...g.routings].sort(
    (a, b) => Number(b.takesNew) - Number(a.takesNew) || Number(b.isActive) - Number(a.isActive) || b.version - a.version,
  )
  const primary = routings[0] ?? null
  const status = styleStatus(routings)
  const chain = primary ? primary.steps.map((s) => s.name) : []
  const preview = chain.length > 2 ? `${chain[0]} → … → ${chain[chain.length - 1]}` : chain.join(' → ')
  const where = whereSummary(g.orders)
  const lastChanged = routings.length ? routings.reduce((a, b) => (new Date(a.updatedAt) > new Date(b.updatedAt) ? a : b)) : null
  const hasDetail = routings.length > 0 || g.orders.length > 0
  const ordersByRouting = new Map<string, StyleOrder[]>()
  for (const o of g.orders) {
    if (!o.routingId) continue
    const arr = ordersByRouting.get(o.routingId) ?? []
    arr.push(o)
    ordersByRouting.set(o.routingId, arr)
  }
  const routingsById = new Map(g.routings.map((r) => [r.id, r]))
  return { routings, primary, status, chain, preview, where, lastChanged, hasDetail, ordersByRouting, routingsById }
}

/** What can be done to one routing, wherever it is shown: the summary's own, or one in the version list. */
function routingActions(
  r: StyleRouting,
  styleId: string,
  handlers: RoutingHandlers,
  perms: { mayEdit: boolean; mayDelete: boolean },
  deleteBlock: string | null,
): RowAction[] {
  const shared = sharedText(r)
  return [
    ...(perms.mayEdit
      ? [
          { key: 'edit', label: shared ? `Edit (${shared.toLowerCase()})` : 'Edit', icon: <Pencil size={14} />, onClick: () => handlers.onEdit(r.id) },
          { key: 'lock', label: r.isLocked ? 'Unlock' : 'Lock, so nobody changes its steps', icon: r.isLocked ? <Unlock size={14} /> : <Lock size={14} />, onClick: () => handlers.onToggleLock(r) },
          r.isActive
            ? { key: 'stop', label: 'Stop using on new orders', icon: <Ban size={14} />, onClick: () => handlers.onToggleActive(r) }
            : { key: 'again', label: 'Use again', icon: <RotateCcw size={14} />, onClick: () => handlers.onToggleActive(r) },
        ]
      : []),
    { key: 'style', label: 'Open the style page', icon: <ExternalLink size={14} />, href: `/masters/routings/style/${styleId}` },
    ...(perms.mayDelete && !shared
      ? [{ key: 'delete', label: 'Delete for good', icon: <Trash2 size={14} />, onClick: () => handlers.onDelete(r), danger: true, disabled: !!deleteBlock, hint: deleteBlock ?? undefined }]
      : []),
  ]
}

/** The summary's own actions: the primary routing's, or just "Open the style page" when it has none. */
function summaryActions(g: StyleGroup, v: StyleView, handlers: RoutingHandlers, perms: { mayEdit: boolean; mayDelete: boolean }): RowAction[] {
  if (!v.primary) return [{ key: 'style', label: 'Open the style page', icon: <ExternalLink size={14} />, href: `/masters/routings/style/${g.style.id}` }]
  const orders = v.ordersByRouting.get(v.primary.id) ?? []
  const deleteBlock = v.primary.isLocked ? 'Unlock it first' : orders.length ? 'Orders were made with it: stop using it instead' : v.primary.boms ? 'A BOM points at it: stop using it instead' : null
  return routingActions(v.primary, g.style.id, handlers, perms, deleteBlock)
}

export function RoutingsByStyle({
  reloadKey,
  onError,
  onMessage,
  onEdit,
  onNew,
}: {
  reloadKey: number
  onError: (m: string | null) => void
  onMessage: (m: string) => void
  /** Opens the routing form on a routing. */
  onEdit: (r: Routing) => void
  /** Opens the routing form for a new routing made for this style. */
  onNew: (styleId: string) => void
}) {
  const { rowsPerPage } = useAppSettings()
  const [groups, setGroups] = useState<StyleGroup[] | null>(null)
  const [counts, setCounts] = useState<Record<Show, number> | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [show, setShow] = useState<Show>('ALL')
  /** Table or cards — a reading preference, not a narrower or wider screen's doing. */
  const [view, setView] = useState<View>('table')
  /** The style opened, by its id. One at a time. */
  const [expanded, setExpanded] = useState<string | null>(null)
  /** The window of deleted routings, to bring one back. */
  const [binOpen, setBinOpen] = useState(false)
  const latest = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [debounced, show])

  const load = useCallback(async () => {
    const ticket = ++latest.current
    setLoading(true)
    onError(null)
    try {
      const qs = new URLSearchParams({ limit: String(rowsPerPage), page: String(page) })
      if (debounced) qs.set('q', debounced)
      if (show !== 'ALL') qs.set('show', show)
      const res = await api.get<ListResponse>(`/masters/routings/by-style?${qs}`)
      if (ticket !== latest.current) return
      setGroups(res.data)
      setCounts(res.counts)
      setTotal(res.pagination.total)
    } catch (err) {
      if (ticket !== latest.current) return
      onError(err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?')
      setGroups([])
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
    // onError is the page's setter; a new reloadKey is how the page asks for a fresh list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, show, rowsPerPage, page, reloadKey])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (fn: () => Promise<{ message?: string }>, fallback: string) => {
    setBusy(true)
    onError(null)
    try {
      const res = await fn()
      onMessage(res.message ?? fallback)
      await load()
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  /** The form needs the whole routing, so it is read fresh before it opens. */
  const edit = async (id: string) => {
    setBusy(true)
    onError(null)
    try {
      onEdit((await api.get<{ data: Routing }>(`/masters/routings/${id}`)).data)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not open that routing.')
    } finally {
      setBusy(false)
    }
  }

  const onToggleLock = (r: StyleRouting) =>
    void act(() => api.patch(`/masters/routings/${r.id}`, { isLocked: !r.isLocked }), r.isLocked ? 'Unlocked.' : 'Locked.')

  const onToggleActive = (r: StyleRouting) => {
    if (r.isActive) {
      if (!confirm(`Stop offering "${r.name}" on new orders? Orders that already have its steps keep them.`)) return
      void act(() => api.patch(`/masters/routings/${r.id}`, { isActive: false }), 'No longer offered.')
    } else {
      void act(() => api.patch(`/masters/routings/${r.id}`, { isActive: true }), 'Offered again.')
    }
  }

  const onDeleteRouting = (r: StyleRouting) => {
    if (!confirm(`Delete "${r.name}" for good? Its steps go with it. This cannot be undone.`)) return
    void act(() => api.delete(`/masters/routings/${r.id}`), 'Deleted.')
  }

  const handlers: RoutingHandlers = { onEdit: (id) => void edit(id), onToggleLock, onToggleActive, onDelete: onDeleteRouting }

  /** A tile narrows the list to its styles; pressed again, back to all. */
  const pick = (v: Show) => setShow((cur) => (cur === v ? 'ALL' : v))
  const narrowed = !!debounced || show !== 'ALL'
  const mayCreate = can('masters', 'create')
  const mayEdit = can('masters', 'edit')
  const mayDelete = can('masters', 'delete')
  const perms = { mayEdit, mayDelete }
  const tiles: Array<{ key: Show; icon: React.ElementType; tone: string; label: string; sub: string; warn?: boolean }> = [
    { key: 'OWN', icon: Route, tone: TONE.teal, label: 'Own routing', sub: 'a routing made for the style' },
    { key: 'SHARED', icon: Share2, tone: TONE.sky, label: 'Shared routing', sub: "a category's or any style's" },
    { key: 'NONE', icon: AlertTriangle, tone: TONE.amber, label: 'No routing', sub: 'orders have no steps to load', warn: true },
    { key: 'ON_ORDERS', icon: Factory, tone: TONE.violet, label: 'Orders in work', sub: 'manufacturing orders running' },
  ]

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <KpiTile
            key={t.key}
            compact
            icon={t.icon}
            tone={t.tone}
            label={t.label}
            value={counts ? String(counts[t.key]) : '…'}
            valueClass={t.warn && counts?.[t.key] ? 'text-amber-500' : 'text-foreground'}
            sub={show === t.key ? 'showing only these · click to show all' : t.sub}
            onClick={() => pick(t.key)}
            active={show === t.key}
          />
        ))}
      </div>

      <div className={cn('glass-card list-scope overflow-hidden p-0 transition-opacity', loading && groups && 'opacity-70')}>
        {/* The list's own toolbar: search, narrow, and table-or-cards, in the same card as the list. */}
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
          <div className="border-border bg-secondary flex h-9 min-w-60 flex-1 items-center gap-2 rounded-lg border px-3">
            <Search size={15} className="text-muted-foreground shrink-0" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search style, routing name, MO or sales order number…"
              className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm focus:outline-none"
              aria-label="Search routings by style"
              data-hotkey="search"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} className="text-muted-foreground hover:text-foreground" aria-label="Clear the search">
                <X size={14} />
              </button>
            )}
          </div>
          <SmartSelect className="form-input h-9 w-auto py-0 text-sm" value={show} onChange={(e) => setShow(e.target.value as Show)} aria-label="Show">
            {(Object.keys(SHOW_LABEL) as Show[]).map((k) => (
              <option key={k} value={k}>
                {SHOW_LABEL[k]}
                {counts ? ` (${counts[k]})` : ''}
              </option>
            ))}
          </SmartSelect>
          {narrowed && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setShow('ALL')
              }}
              className="text-primary px-1 text-xs hover:underline"
            >
              Clear
            </button>
          )}
          <span className="text-muted-foreground ml-auto pl-2 text-xs tabular-nums">{loading && !groups ? 'Loading…' : plural(total, 'style')}</span>
          {/* Table or cards. A reading preference — nothing about the data changes, so it stays put while filters and pages do. */}
          <div className="border-border flex items-center gap-0.5 rounded-lg border p-0.5" role="radiogroup" aria-label="Show the list as">
            <button
              type="button"
              role="radio"
              aria-checked={view === 'table'}
              onClick={() => setView('table')}
              title="Table"
              className={cn('flex h-7 w-7 items-center justify-center rounded-md transition-colors', view === 'table' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}
            >
              <List size={14} />
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'cards'}
              onClick={() => setView('cards')}
              title="Cards"
              className={cn('flex h-7 w-7 items-center justify-center rounded-md transition-colors', view === 'cards' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}
            >
              <LayoutGrid size={14} />
            </button>
          </div>
          <button type="button" className="btn-ghost h-9 px-2.5 text-xs" onClick={() => setBinOpen(true)} title="Routings deleted, to bring one back">
            <History size={14} /> Deleted routings
          </button>
        </div>

        {loading && !groups ? (
          <div className={view === 'cards' ? 'grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-2 p-4'}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={view === 'cards' ? 'skeleton h-40 w-full rounded-xl' : 'skeleton h-12 w-full rounded-lg'} />
            ))}
          </div>
        ) : !groups || groups.length === 0 ? (
          <div className="p-10 text-center">
            <Route size={22} className="text-muted-foreground mx-auto mb-3" />
            <p className="text-foreground text-sm font-medium">{narrowed ? 'Nothing matches that' : 'No styles yet'}</p>
            <p className="text-muted-foreground mt-1 text-xs">
              {narrowed ? 'Clear the search, or show all styles.' : 'Add a style under Masters → Styles, then give it a routing here.'}
            </p>
          </div>
        ) : view === 'cards' ? (
          <>
            <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
              {groups.map((g) => (
                <StyleCard
                  key={g.style.id}
                  group={g}
                  open={expanded === g.style.id}
                  onToggle={() => setExpanded(expanded === g.style.id ? null : g.style.id)}
                  busy={busy}
                  mayCreate={mayCreate}
                  perms={perms}
                  handlers={handlers}
                  onNewRouting={onNew}
                />
              ))}
            </div>
            <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />
          </>
        ) : (
          <>
            <ScrollableTable>
              {/* Each column a set share of the width, so every row lines up and a wider screen spreads the room evenly; the routing's name takes what is left. */}
              <table className="data-table table-compact w-full min-w-[1200px] table-fixed">
                <colgroup>
                  <col style={{ width: 36 }} />
                  <col style={{ width: '15%' }} />
                  <col />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '13%' }} />
                  <col style={{ width: '9%' }} />
                  <col style={{ width: 90 }} />
                </colgroup>
                <thead>
                  <tr className="bg-secondary [&>th]:whitespace-nowrap">
                    <th />
                    <th>Style</th>
                    <th>Routing</th>
                    <th>Status</th>
                    <th>Steps</th>
                    <th>Orders</th>
                    <th>Where the work is</th>
                    <th>Last changed</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g, gi) => {
                    const open = expanded === g.style.id
                    const toggle = () => setExpanded(open ? null : g.style.id)
                    const v = deriveStyle(g)
                    const { routings, primary } = v
                    const actions = summaryActions(g, v, handlers, perms)

                    return (
                      <Fragment key={g.style.id}>
                        <tr data-row tabIndex={gi === 0 ? 0 : -1} className={cn(!open && '!border-b-border')}>
                          <td>
                            <button
                              className={cn(
                                'flex h-7 w-7 items-center justify-center rounded-lg transition-colors',
                                !v.hasDetail ? 'text-muted-foreground cursor-not-allowed opacity-50' : 'bg-primary/10 text-primary hover:bg-primary/20',
                              )}
                              onClick={toggle}
                              disabled={!v.hasDetail}
                              title={!v.hasDetail ? 'Nothing to show yet' : open ? 'Hide details' : 'Show its routings and orders'}
                              aria-label={`${open ? 'Hide' : 'Show'} routings and orders for ${g.style.code}`}
                              aria-expanded={open}
                              data-row-open
                            >
                              {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </button>
                          </td>
                          <StyleCell group={g} />
                          <td className={cn(primary && !primary.isActive && 'opacity-70')}>
                            {routings.length === 0 ? (
                              <div className="flex items-center gap-2">
                                <span className="text-muted-foreground text-sm">None yet</span>
                                {mayCreate && (
                                  <button className="btn-primary h-7 px-2.5 text-xs" onClick={() => onNew(g.style.id)} disabled={busy}>
                                    <Plus size={13} /> Make routing
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="min-w-0">
                                <div className="text-foreground truncate text-sm font-medium" title={primary!.name}>
                                  {primary!.name}
                                </div>
                                <div className="text-muted-foreground flex items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-[11px]">
                                  <span className="font-mono">v{primary!.version}</span>
                                  {primary!.fabric && <span>· {primary!.fabric}</span>}
                                  {sharedText(primary!) && <span className="text-primary">· {sharedText(primary!)}</span>}
                                </div>
                                {routings.length > 1 && (
                                  <button type="button" onClick={toggle} className="text-primary mt-0.5 text-[11px] hover:underline">
                                    +{routings.length - 1} more {routings.length - 1 === 1 ? 'version' : 'versions'}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className={v.status.badge}>{v.status.label}</span>
                            <div className="text-muted-foreground mt-0.5 truncate text-[11px]">{v.status.sub}</div>
                          </td>
                          <td>
                            {primary ? (
                              <>
                                <div className="text-foreground text-sm tabular-nums">{plural(primary.steps.length, 'step')}</div>
                                <div className="text-muted-foreground truncate text-[11px]" title={v.chain.join(' → ')}>
                                  {v.preview || '—'}
                                </div>
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <OrdersCell orders={g.orders} />
                          <td className="text-xs">
                            {v.where ? (
                              <span className="text-foreground line-clamp-2" title={v.where}>
                                {v.where}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="text-xs">
                            {v.lastChanged ? (
                              <>
                                <div className="text-foreground">{formatDate(v.lastChanged.updatedAt)}</div>
                                {v.lastChanged.updatedBy && (
                                  <div className="text-muted-foreground truncate" title={`by ${v.lastChanged.updatedBy}`}>
                                    by {v.lastChanged.updatedBy}
                                  </div>
                                )}
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="text-right">
                            <div className="flex justify-end gap-1">
                              {mayEdit && primary && (
                                <button className="btn-secondary h-7 w-7 shrink-0 p-0" onClick={() => void edit(primary.id)} disabled={busy} title={`Edit ${primary.name}`} aria-label={`Edit ${primary.name}`}>
                                  <Pencil size={13} />
                                </button>
                              )}
                              <ActionMenu compact label={`Actions for ${g.style.code}`} items={actions} />
                            </div>
                          </td>
                        </tr>
                        {open && (
                          <tr className={cn(gi === groups.length - 1 && '!border-b-border')}>
                            <td colSpan={COLS} className="bg-secondary/30 !p-2">
                              {/* `100cqw`, not `w-full`: this cell spans a table that
                                scrolls sideways, often well past the screen, so a plain
                                `w-full` panel stretches with it. `.list-scope` on the
                                card is the sized ancestor `cqw` reads from — the row's
                                own on-screen width regardless of how far the table
                                under it scrolls (the purchase goods-receipt list). */}
                              <div className="w-[100cqw]">
                                <StyleDetail
                                  group={g}
                                  view={v}
                                  busy={busy}
                                  mayCreate={mayCreate}
                                  perms={perms}
                                  handlers={handlers}
                                  onNewRouting={onNew}
                                />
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
            <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />
          </>
        )}
      </div>
      <DeletedRoutings
        open={binOpen}
        onClose={() => setBinOpen(false)}
        onRestored={(m) => {
          onMessage(m)
          void load()
        }}
      />
    </div>
  )
}

/** The style: code (opening the style's page) and category over its name. */
function StyleCell({ group: g }: { group: StyleGroup }) {
  return (
    <td>
      <div className="flex items-baseline gap-1.5 overflow-hidden whitespace-nowrap">
        <Link
          href={`/masters/routings/style/${g.style.id}`}
          className="text-primary font-mono text-xs font-semibold hover:underline"
          title="Open the style page: each step, and where its orders stand at each"
        >
          {g.style.code}
        </Link>
        {g.style.category && <span className="text-muted-foreground text-[11px]">{g.style.category}</span>}
        {g.style.brandType === 'VHAGAR' && <span className="vhagar-accent text-[11px] font-bold">VHAGAR</span>}
      </div>
      <div className="text-foreground line-clamp-2 text-sm font-medium" title={g.style.name}>
        {g.style.name}
      </div>
    </td>
  )
}

/** The orders a row is about: how many are in work and finished, and their numbers. */
function OrdersCell({ orders }: { orders: StyleOrder[] }) {
  if (!orders.length) return <td className="text-muted-foreground text-xs">None yet</td>
  const running = moCount(orders.filter((o) => o.open))
  const finished = moCount(orders) - running
  const numbers = moNumbers(orders)
  return (
    <td>
      <div className="text-foreground truncate text-sm">{[running ? `${running} in work` : '', finished ? `${finished} finished` : ''].filter(Boolean).join(' · ')}</div>
      <div className="text-muted-foreground truncate font-mono text-[11px]" title={numbers.join(', ')}>
        {numbers[0]}
        {numbers.length > 1 ? ` +${numbers.length - 1}` : ''}
      </div>
    </td>
  )
}

/**
 * One style as a card: the same figures the table's row carries — routing,
 * status, steps, orders, where the work is, last changed — read top to
 * bottom instead of across, so a phone or a quick scan down a long list
 * reads it as easily as a wide desk does. "Full details" opens the same
 * three panels the table's own row does.
 */
function StyleCard({
  group: g,
  open,
  onToggle,
  busy,
  mayCreate,
  perms,
  handlers,
  onNewRouting,
}: {
  group: StyleGroup
  open: boolean
  onToggle: () => void
  busy: boolean
  mayCreate: boolean
  perms: { mayEdit: boolean; mayDelete: boolean }
  handlers: RoutingHandlers
  onNewRouting: (styleId: string) => void
}) {
  const v = deriveStyle(g)
  const { routings, primary } = v
  const running = moCount(g.orders.filter((o) => o.open))
  const finished = moCount(g.orders) - running
  const actions = summaryActions(g, v, handlers, perms)

  return (
    <div className="border-border bg-card overflow-hidden rounded-xl border">
      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link href={`/masters/routings/style/${g.style.id}`} className="text-primary font-mono text-xs font-semibold hover:underline">
                {g.style.code}
              </Link>
              {g.style.category && <span className="text-muted-foreground text-[11px]">{g.style.category}</span>}
              {g.style.brandType === 'VHAGAR' && <span className="vhagar-accent text-[11px] font-bold">VHAGAR</span>}
            </div>
            <p className="text-foreground mt-0.5 truncate text-sm font-medium" title={g.style.name}>
              {g.style.name}
            </p>
          </div>
          <span className={cn(v.status.badge, 'shrink-0')}>{v.status.label}</span>
        </div>

        <div className="border-border/70 mt-2.5 border-t pt-2.5">
          {routings.length === 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-sm">No routing yet</span>
              {mayCreate && (
                <button className="btn-primary h-7 px-2.5 text-xs" onClick={() => onNewRouting(g.style.id)} disabled={busy}>
                  <Plus size={13} /> Make routing
                </button>
              )}
            </div>
          ) : (
            <>
              <p className="text-foreground truncate text-sm font-medium" title={primary!.name}>
                {primary!.name}
              </p>
              <p className="text-muted-foreground truncate text-[11px]">
                <span className="font-mono">v{primary!.version}</span>
                {primary!.fabric ? ` · ${primary!.fabric}` : ''}
                {routings.length > 1 ? ` · +${routings.length - 1} more ${routings.length - 1 === 1 ? 'version' : 'versions'}` : ''}
              </p>
            </>
          )}
        </div>

        <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Steps</dt>
          <dd className="text-foreground min-w-0">
            {primary ? (
              <>
                {plural(primary.steps.length, 'step')}
                {v.preview && <span className="text-muted-foreground"> · {v.preview}</span>}
              </>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Orders</dt>
          <dd className="text-foreground min-w-0">
            {g.orders.length ? (
              [running ? `${running} in work` : '', finished ? `${finished} finished` : ''].filter(Boolean).join(' · ')
            ) : (
              <span className="text-muted-foreground">None yet</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Where</dt>
          <dd className="text-foreground min-w-0 truncate" title={v.where ?? undefined}>
            {v.where ?? <span className="text-muted-foreground">—</span>}
          </dd>
          <dt className="text-muted-foreground">Changed</dt>
          <dd className="text-foreground min-w-0">
            {v.lastChanged ? (
              <>
                {formatDate(v.lastChanged.updatedAt)}
                {v.lastChanged.updatedBy ? <span className="text-muted-foreground"> · {v.lastChanged.updatedBy}</span> : ''}
              </>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </dd>
        </dl>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onToggle}
            disabled={!v.hasDetail}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
              !v.hasDetail ? 'text-muted-foreground cursor-not-allowed opacity-50' : 'bg-primary/10 text-primary hover:bg-primary/20',
            )}
            aria-expanded={open}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {open ? 'Hide details' : 'Full details'}
          </button>
          <ActionMenu label={`Actions for ${g.style.code}`} items={actions} />
        </div>
      </div>

      {open && (
        <div className="border-border bg-secondary/30 border-t p-2">
          <StyleDetail group={g} view={v} busy={busy} mayCreate={mayCreate} perms={perms} handlers={handlers} onNewRouting={onNewRouting} stacked />
        </div>
      )}
    </div>
  )
}

/**
 * Opened: the steps of the routing in use, every routing the style has ever
 * had, and every order it has made. The table's row and a card both open
 * this, `stacked` the only difference — a card has no room for the table's
 * two-across layout.
 */
function StyleDetail({
  group: g,
  view: v,
  busy,
  mayCreate,
  perms,
  handlers,
  onNewRouting,
  stacked = false,
}: {
  group: StyleGroup
  view: StyleView
  busy: boolean
  mayCreate: boolean
  perms: { mayEdit: boolean; mayDelete: boolean }
  handlers: RoutingHandlers
  onNewRouting: (styleId: string) => void
  stacked?: boolean
}) {
  const { routings, primary, ordersByRouting, routingsById } = v
  return (
    <div className={stacked ? 'space-y-2' : 'grid gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'}>
      <div className="space-y-2">
        {primary && (
          <RowPanel icon={Route} title="Steps, in order" note={`${primary.name} · v${primary.version}`}>
            <div className="p-3">
              <ol className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-xs">
                {primary.steps.map((s, i) => (
                  <li key={`${s.sequence}-${i}`} className="flex items-center gap-1">
                    {i > 0 && <ArrowRight size={12} className="text-muted-foreground shrink-0" aria-hidden />}
                    <span className="border-border bg-secondary/60 text-foreground whitespace-nowrap rounded-md border px-2 py-0.5">
                      <span className="text-muted-foreground tabular-nums">{s.sequence}.</span> {s.name}
                      {s.isQcStep && <span className="text-primary"> (check)</span>}
                      {s.execution === 'OUTSOURCED' && <span className="text-muted-foreground"> (outside unit)</span>}
                      {s.skip !== 'NEVER' && <span className="text-muted-foreground"> (can be skipped)</span>}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="text-muted-foreground mt-3 text-[11px]">
                Changing the steps makes the next version for orders to come; an order keeps the steps it was given.
                {primary.boms ? ` ${plural(primary.boms, 'BOM')} point${primary.boms === 1 ? 's' : ''} at it.` : ''}
              </p>
            </div>
          </RowPanel>
        )}
        <RowPanel icon={History} title="Every routing of this style" note={routings.length ? plural(routings.length, 'routing') : undefined}>
          {routings.length === 0 ? (
            <div className="flex flex-wrap items-center gap-2 p-3">
              <span className="text-muted-foreground text-sm">No routing yet.</span>
              {mayCreate && (
                <button className="btn-primary h-7 px-2.5 text-xs" onClick={() => onNewRouting(g.style.id)} disabled={busy}>
                  <Plus size={13} /> Make routing
                </button>
              )}
            </div>
          ) : stacked ? (
            <RoutingsList routings={routings} ordersByRouting={ordersByRouting} styleId={g.style.id} busy={busy} perms={perms} handlers={handlers} />
          ) : (
            <RoutingsSubtable routings={routings} ordersByRouting={ordersByRouting} styleId={g.style.id} busy={busy} perms={perms} handlers={handlers} />
          )}
        </RowPanel>
      </div>
      <RowPanel icon={Factory} title="Orders" note={g.orders.length ? plural(g.orders.length, 'order') : undefined}>
        {g.orders.length === 0 ? (
          <p className="text-muted-foreground p-3 text-xs">None yet.</p>
        ) : stacked ? (
          <OrdersList orders={g.orders} routingsById={routingsById} />
        ) : (
          <OrdersTable orders={g.orders} routingsById={routingsById} />
        )}
      </RowPanel>
    </div>
  )
}

/**
 * Every routing a style has ever had, as a card's worth of width can read it:
 * a block each rather than a six-column table, which a card is too narrow
 * for — the same information `RoutingsSubtable` sets out in columns.
 */
function RoutingsList({
  routings,
  ordersByRouting,
  styleId,
  busy,
  perms,
  handlers,
}: {
  routings: StyleRouting[]
  ordersByRouting: Map<string, StyleOrder[]>
  styleId: string
  busy: boolean
  perms: { mayEdit: boolean; mayDelete: boolean }
  handlers: RoutingHandlers
}) {
  return (
    <div className="divide-border/60 divide-y">
      {routings.map((r) => {
        const shared = sharedText(r)
        const orders = ordersByRouting.get(r.id) ?? []
        const status = statusOf(r, orders)
        const deleteBlock = r.isLocked ? 'Unlock it first' : orders.length ? 'Orders were made with it: stop using it instead' : r.boms ? 'A BOM points at it: stop using it instead' : null
        const actions = routingActions(r, styleId, handlers, perms, deleteBlock)
        return (
          <div key={r.id} className={cn('flex items-start justify-between gap-2 p-2.5', !r.isActive && 'opacity-70')}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-foreground truncate text-xs font-medium" title={r.name}>
                  {r.name}
                </span>
                <span className={status.badge}>{status.label}</span>
              </div>
              <div className="text-muted-foreground mt-0.5 truncate text-[11px]">
                <span className="font-mono">v{r.version}</span>
                {r.fabric ? ` · ${r.fabric}` : ''}
                {shared ? ` · ${shared}` : ''}
              </div>
              <div className="text-muted-foreground mt-1 text-[11px]">
                {plural(r.steps.length, 'step')} · {orders.length ? plural(moCount(orders), 'order') : 'no orders'} · {formatDate(r.updatedAt)}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {perms.mayEdit && (
                <button className="btn-secondary h-7 w-7 shrink-0 p-0" onClick={() => handlers.onEdit(r.id)} disabled={busy} title={`Edit ${r.name}`} aria-label={`Edit ${r.name}`}>
                  <Pencil size={12} />
                </button>
              )}
              <ActionMenu compact label={`Actions for ${r.name}`} items={actions} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Every routing a style has ever had, newest/in-use first: its status, steps and orders, and what can be done to it. */
function RoutingsSubtable({
  routings,
  ordersByRouting,
  styleId,
  busy,
  perms,
  handlers,
}: {
  routings: StyleRouting[]
  ordersByRouting: Map<string, StyleOrder[]>
  styleId: string
  busy: boolean
  perms: { mayEdit: boolean; mayDelete: boolean }
  handlers: RoutingHandlers
}) {
  return (
    <table className="subtable w-full table-fixed">
      <colgroup>
        <col style={{ width: '30%' }} />
        <col style={{ width: '14%' }} />
        <col style={{ width: '20%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '13%' }} />
        <col style={{ width: 96 }} />
      </colgroup>
      <thead className="sticky top-0 z-10">
        <tr className="[&>th]:whitespace-nowrap">
          <th>Routing</th>
          <th>Status</th>
          <th>Steps</th>
          <th>Orders</th>
          <th>Last changed</th>
          <th className="text-right">Actions</th>
        </tr>
      </thead>
      <tbody>
        {routings.map((r) => {
          const shared = sharedText(r)
          const orders = ordersByRouting.get(r.id) ?? []
          const status = statusOf(r, orders)
          const chain = r.steps.map((s) => s.name)
          const preview = chain.length > 2 ? `${chain[0]} → … → ${chain[chain.length - 1]}` : chain.join(' → ')
          const deleteBlock = r.isLocked ? 'Unlock it first' : orders.length ? 'Orders were made with it: stop using it instead' : r.boms ? 'A BOM points at it: stop using it instead' : null
          const actions = routingActions(r, styleId, handlers, perms, deleteBlock)
          return (
            <tr key={r.id} className={!r.isActive ? 'opacity-70' : undefined}>
              <td>
                <div className="text-foreground truncate font-medium" title={r.name}>
                  {r.name}
                </div>
                <div className="text-muted-foreground flex items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-[10px]">
                  <span className="font-mono">v{r.version}</span>
                  {r.fabric && <span>· {r.fabric}</span>}
                  {shared && <span className="text-primary">· {shared}</span>}
                </div>
              </td>
              <td>
                <span className={status.badge}>{status.label}</span>
                <div className="text-muted-foreground mt-0.5 truncate text-[10px]" title={r.isLocked ? `Locked · ${status.sub}` : status.sub}>
                  {r.isLocked && (
                    <>
                      <Lock size={9} className="-mt-0.5 inline" /> locked ·{' '}
                    </>
                  )}
                  {status.sub}
                </div>
              </td>
              <td>
                <div className="text-foreground tabular-nums">{plural(r.steps.length, 'step')}</div>
                <div className="text-muted-foreground truncate text-[10px]" title={chain.join(' → ')}>
                  {preview || '—'}
                </div>
              </td>
              <td className="whitespace-nowrap">{orders.length ? plural(moCount(orders), 'order') : <span className="text-muted-foreground">None</span>}</td>
              <td className="whitespace-nowrap">
                {formatDate(r.updatedAt)}
                {r.updatedBy && <div className="text-muted-foreground truncate">by {r.updatedBy}</div>}
              </td>
              <td className="text-right">
                <div className="flex justify-end gap-1">
                  {perms.mayEdit && (
                    <button className="btn-secondary h-7 w-7 shrink-0 p-0" onClick={() => handlers.onEdit(r.id)} disabled={busy} title={`Edit ${r.name}`} aria-label={`Edit ${r.name}`}>
                      <Pencil size={12} />
                    </button>
                  )}
                  <ActionMenu compact label={`Actions for ${r.name}`} items={actions} />
                </div>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** Every order of the style, as a card's worth of width can read it: a block each, the same figures `OrdersTable` sets out in columns. */
function OrdersList({ orders, routingsById }: { orders: StyleOrder[]; routingsById: Map<string, StyleRouting> }) {
  return (
    <div className="divide-border/60 divide-y">
      {orders.map((o) => {
        const r = o.routingId ? routingsById.get(o.routingId) : undefined
        return (
          <div key={o.lineId} className="p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <Link href={`/production/orders?open=${o.moId}`} className="text-primary font-mono text-xs hover:underline">
                {o.moNumber}
              </Link>
              <span className="text-muted-foreground text-[11px]">{MO_STATUS[o.status] ?? o.status}</span>
            </div>
            <div className="text-muted-foreground mt-0.5 text-[11px]">
              {o.so ? `${o.so.soNumber} · ${o.so.customer}` : 'For stock'}
              {o.color ? ` · ${o.color}` : ''} · {o.planned.toLocaleString('en-IN')} pcs
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]">
              <span className="text-muted-foreground truncate">
                {o.routingId ? (
                  <>
                    {r ? `${r.name} · ` : ''}
                    {o.routingVersion != null ? `v${o.routingVersion}` : '—'}
                    {r && o.routingVersion != null && o.routingVersion < r.version ? ' · older steps' : ''}
                  </>
                ) : (
                  'Waiting for stages'
                )}
              </span>
              <span className="text-foreground shrink-0">{whereText(o)}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Every order of the style: which routing (or none yet) it took, colour, pieces, and where it is. */
function OrdersTable({ orders, routingsById }: { orders: StyleOrder[]; routingsById: Map<string, StyleRouting> }) {
  return (
    <table className="subtable w-full table-fixed">
      <colgroup>
        <col style={{ width: '12%' }} />
        <col style={{ width: '19%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '8%' }} />
        <col style={{ width: '16%' }} />
        <col />
      </colgroup>
      <thead className="sticky top-0 z-10">
        <tr className="[&>th]:whitespace-nowrap">
          <th>Order</th>
          <th>Sales order · customer</th>
          <th>Colour</th>
          <th className="text-right">Pieces</th>
          <th>Routing</th>
          <th>Where it is</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => {
          const r = o.routingId ? routingsById.get(o.routingId) : undefined
          return (
            <tr key={o.lineId}>
              <td className="whitespace-nowrap">
                <Link href={`/production/orders?open=${o.moId}`} className="text-primary font-mono hover:underline">
                  {o.moNumber}
                </Link>
                <div className="text-muted-foreground text-[10px]">{MO_STATUS[o.status] ?? o.status}</div>
              </td>
              <td>
                {o.so ? (
                  <>
                    <Link href={`/sales/orders?q=${encodeURIComponent(o.so.soNumber)}`} className="text-primary font-mono hover:underline">
                      {o.so.soNumber}
                    </Link>
                    <div className="text-muted-foreground truncate text-[10px]">{o.so.customer}</div>
                  </>
                ) : (
                  <span className="text-muted-foreground">For stock</span>
                )}
              </td>
              <td className="whitespace-nowrap">{o.color || '—'}</td>
              <td className="whitespace-nowrap text-right tabular-nums">{o.planned.toLocaleString('en-IN')}</td>
              <td className="whitespace-nowrap">
                {o.routingId ? (
                  <>
                    {r && (
                      <div className="truncate" title={r.name}>
                        {r.name}
                      </div>
                    )}
                    <div className="text-muted-foreground text-[10px]">
                      {o.routingVersion != null ? `v${o.routingVersion}` : '—'}
                      {r && o.routingVersion != null && o.routingVersion < r.version && <span className="warn-text"> · older steps</span>}
                    </div>
                  </>
                ) : (
                  <span className="text-muted-foreground">Waiting for stages</span>
                )}
              </td>
              <td>{whereText(o)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
