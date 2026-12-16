'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Ban,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  History,
  LayoutGrid,
  Layers,
  List,
  Lock,
  Pencil,
  RotateCcw,
  Route,
  Search,
  Trash2,
  Unlock,
  X,
} from 'lucide-react'
import Link from 'next/link'
import { api, ApiError, can, currentUser, type Paginated } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { cn } from '@/lib/utils'
import type { Routing } from '@/components/masters/RoutingFormDialog'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { RowPanel } from '@/components/tables/RowPanel'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { Pagination } from '@/components/tables/Pagination'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { useAppSettings } from '@/lib/appSettings'
import { itemShade } from '@/lib/items'
import { changed } from './track'

type View = 'table' | 'cards'

/** Columns: the toggle, Routing, For, Fabric, Steps, Status, Last changed, Actions. */
const COLS = 8

/** Why a routing cannot be deleted, if it cannot: what uses it. */
function usedBy(r: Routing): string | null {
  const mos = r._count?.mos ?? 0
  const boms = r._count?.boms ?? 0
  const uses = [mos ? `${mos} ${mos === 1 ? 'order' : 'orders'}` : null, boms ? `${boms} ${boms === 1 ? 'BOM' : 'BOMs'}` : null].filter(Boolean)
  return uses.length ? uses.join(' and ') : null
}

/** What a routing is — not scoped to any one style, so just "in use" or "stopped", with what uses it. */
function routingStatus(r: Routing): { badge: string; label: string; sub: string } {
  const used = usedBy(r)
  if (!r.isActive) return { badge: 'badge-neutral', label: 'Stopped', sub: used ? `kept for its ${used}` : 'not offered' }
  return { badge: 'badge-success', label: 'In use', sub: used ? `used on ${used}` : 'not used yet' }
}

/** "For style D-SH-2601" or "Shared: every Shirt style" or "Shared: any style". */
function forText(r: Routing): string {
  if (r.style) return `${r.style.code} — ${r.style.name}`
  if (r.category) return `Shared: every ${r.category} style`
  return 'Shared: any style'
}

/** A routing's steps, in sequence, with each's own notes. */
function orderedSteps(r: Routing) {
  return [...(r.steps ?? [])].sort((a, b) => a.sequence - b.sequence)
}

/** "6 processes" and a short preview: "Cutting → … → Packing". */
function stepsPreview(r: Routing): { count: number; preview: string } {
  const steps = orderedSteps(r)
  const names = steps.map((s) => s.operation?.name ?? 'Process')
  return { count: steps.length, preview: names.length > 2 ? `${names[0]} → … → ${names[names.length - 1]}` : names.join(' → ') }
}

/** The actions a routing offers: Lock, Stop using (or Use again), Delete — Edit sits beside the menu as its own button. */
function routingActions(
  r: Routing,
  handlers: { onToggleLock: () => void; onToggleActive: () => void; onDelete: () => void },
  mayDelete: boolean,
): RowAction[] {
  const used = usedBy(r)
  const deleteBlock = used ? `Used on ${used}, so it is kept. Stop using it instead.` : r.isLocked ? 'Unlock it first' : null
  return [
    { key: 'lock', label: r.isLocked ? 'Unlock' : 'Lock, so nobody changes its processes', icon: r.isLocked ? <Unlock size={14} /> : <Lock size={14} />, onClick: handlers.onToggleLock },
    r.isActive
      ? { key: 'stop', label: 'Stop using on new orders', icon: <Ban size={14} />, onClick: handlers.onToggleActive }
      : { key: 'again', label: 'Use again', icon: <RotateCcw size={14} />, onClick: handlers.onToggleActive },
    ...(r.style ? [{ key: 'style', label: 'Open the style page', icon: <ExternalLink size={14} />, href: `/masters/routings/style/${r.style.id}` }] : []),
    ...(mayDelete
      ? [{ key: 'delete', label: 'Delete for good', icon: <Trash2 size={14} />, onClick: handlers.onDelete, danger: true, disabled: !!deleteBlock, hint: deleteBlock ?? undefined }]
      : []),
  ]
}

/**
 * Every routing — for one style, for a category, or for any style — with its
 * fabric, its steps, and who changed it last; to edit, lock, stop using or
 * delete. The second tab of Masters → Routings; the first is the styles.
 * Shared routings (a category's, or one for any style) are only reached
 * here, so the "For" filter picks them out.
 *
 * Delete is for a routing nothing uses. One that an order or a BOM points at
 * is stopped instead — kept for them, off new orders — and can be used again.
 */
export function RoutingList({ reloadKey, onEdit, onMessage, onError }: { reloadKey: number; onEdit: (r: Routing) => void; onMessage: (m: string) => void; onError: (m: string | null) => void }) {
  const { rowsPerPage } = useAppSettings()
  const [rows, setRows] = useState<Routing[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [applies, setApplies] = useState('')
  const [activeOnly, setActiveOnly] = useState(true)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<View>('table')
  /** The routing opened, by its id. One at a time. */
  const [expanded, setExpanded] = useState<string | null>(null)
  const latest = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [debounced, applies, activeOnly])

  const load = useCallback(async () => {
    const ticket = ++latest.current
    setLoading(true)
    onError(null)
    try {
      const qs = new URLSearchParams({ limit: String(rowsPerPage), page: String(page) })
      if (debounced) qs.set('q', debounced)
      if (activeOnly) qs.set('active', 'true')
      if (applies) qs.set('applies', applies)
      const res = await api.get<Paginated<Routing>>(`/masters/routings?${qs}`)
      if (ticket !== latest.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
    } catch (err) {
      if (ticket !== latest.current) return
      onError(err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?')
      setRows([])
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
    // onError is the page's setter; a new reloadKey is how the page asks for a fresh list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, activeOnly, applies, rowsPerPage, page, reloadKey])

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
  const mayEdit = can('masters', 'edit')
  // Delete for good is an Admin's or Super Admin's (3 Dec 2026).
  const mayDelete = can('masters', 'delete') && isAdminRole(currentUser()?.role)

  const handlersFor = (r: Routing) => ({
    onToggleLock: () => void act(() => api.patch(`/masters/routings/${r.id}`, { isLocked: !r.isLocked }), r.isLocked ? 'Unlocked.' : 'Locked.'),
    onToggleActive: () => {
      if (r.isActive) {
        if (!confirm(`Stop offering "${r.name}" on new orders? Orders that already have its stages keep them.`)) return
        void act(() => api.patch(`/masters/routings/${r.id}`, { isActive: false }), 'No longer offered.')
      } else {
        void act(() => api.patch(`/masters/routings/${r.id}`, { isActive: true }), 'Offered again.')
      }
    },
    onDelete: () => {
      if (confirm(`Delete "${r.name}" for good? Its steps go with it. This cannot be undone.`)) {
        void act(() => api.delete(`/masters/routings/${r.id}`), 'Deleted.')
      }
    },
  })

  const narrowed = !!debounced || !!applies || !activeOnly

  return (
    <div className="glass-card list-scope overflow-hidden p-0">
      {/* The same toolbar shape the "By style" tab uses: search, narrow, table-or-cards. */}
      <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
        <div className="border-border bg-secondary flex h-9 min-w-60 flex-1 items-center gap-2 rounded-lg border px-3">
          <Search size={15} className="text-muted-foreground shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search routing, style, fabric or category…"
            className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm focus:outline-none"
            aria-label="Search routings"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="text-muted-foreground hover:text-foreground" aria-label="Clear the search">
              <X size={14} />
            </button>
          )}
        </div>
        <SmartSelect className="form-input h-9 w-auto py-0 text-sm" value={applies} onChange={(e) => setApplies(e.target.value)} aria-label="For">
          <option value="">All routings</option>
          <option value="STYLE">For one style</option>
          <option value="CATEGORY">Shared: for a category</option>
          <option value="ANY">Shared: for any style</option>
        </SmartSelect>
        <label className="text-muted-foreground flex h-9 cursor-pointer select-none items-center gap-2 px-1 text-xs">
          <input type="checkbox" className="accent-primary" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
          In use only
        </label>
        {narrowed && (
          <button
            type="button"
            onClick={() => {
              setSearch('')
              setApplies('')
              setActiveOnly(true)
            }}
            className="text-primary px-1 text-xs hover:underline"
          >
            Clear
          </button>
        )}
        <span className="text-muted-foreground ml-auto pl-2 text-xs tabular-nums">{loading && !rows.length ? 'Loading…' : `${total} routing${total === 1 ? '' : 's'}`}</span>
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
      </div>

      {loading && rows.length === 0 ? (
        <div className={view === 'cards' ? 'grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-2 p-4'}>
          {[0, 1, 2].map((i) => (
            <div key={i} className={view === 'cards' ? 'skeleton h-32 w-full rounded-xl' : 'skeleton h-12 w-full rounded-lg'} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="p-10 text-center">
          <Route size={22} className="text-muted-foreground mx-auto mb-3" />
          <p className="text-foreground text-sm font-medium">{narrowed ? 'Nothing matches that' : 'No routings yet'}</p>
          <p className="text-muted-foreground mt-1 text-xs">
            {narrowed ? 'Clear the search, or the filter.' : 'Make one: cutting first, then each process in order, to the last check.'}
          </p>
        </div>
      ) : view === 'cards' ? (
        <>
          <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((r) => (
              <RoutingCard
                key={r.id}
                routing={r}
                open={expanded === r.id}
                onToggle={() => setExpanded(expanded === r.id ? null : r.id)}
                busy={busy}
                mayEdit={mayEdit}
                mayDelete={mayDelete}
                onEdit={() => onEdit(r)}
                handlers={handlersFor(r)}
              />
            ))}
          </div>
          <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />
        </>
      ) : (
        <>
          <ScrollableTable>
            <table className="data-table table-compact w-full min-w-[1100px] table-fixed">
              <colgroup>
                <col style={{ width: 36 }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '15%' }} />
                <col />
                <col style={{ width: '10%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: 86 }} />
              </colgroup>
              <thead>
                <tr className="bg-secondary [&>th]:whitespace-nowrap">
                  <th />
                  <th>Routing</th>
                  <th>For</th>
                  <th>Fabric</th>
                  <th>Steps</th>
                  <th>Status</th>
                  <th>Last changed</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => {
                  const open = expanded === r.id
                  const toggle = () => setExpanded(open ? null : r.id)
                  const status = routingStatus(r)
                  const steps = stepsPreview(r)
                  const stamp = changed(r)
                  const actions = routingActions(r, handlersFor(r), mayDelete)
                  const hasSteps = steps.count > 0

                  return (
                    <Fragment key={r.id}>
                      <tr data-row tabIndex={ri === 0 ? 0 : -1} className={cn(!open && '!border-b-border')}>
                        <td>
                          <button
                            className={cn(
                              'flex h-7 w-7 items-center justify-center rounded-lg transition-colors',
                              !hasSteps ? 'text-muted-foreground cursor-not-allowed opacity-50' : 'bg-primary/10 text-primary hover:bg-primary/20',
                            )}
                            onClick={toggle}
                            disabled={!hasSteps}
                            title={!hasSteps ? 'No steps yet' : open ? 'Hide its steps' : 'Show its steps'}
                            aria-label={`${open ? 'Hide' : 'Show'} the steps of ${r.name}`}
                            aria-expanded={open}
                            data-row-open
                          >
                            {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          </button>
                        </td>
                        <td>
                          <div className="text-foreground truncate text-sm font-medium" title={r.name}>
                            {r.name}
                          </div>
                          <div className="text-muted-foreground flex items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-[11px]">
                            <span className="font-mono">v{r.version}</span>
                            {r.isLocked && (
                              <span className="inline-flex items-center gap-0.5">
                                <Lock size={10} /> locked
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="text-xs">
                          {r.style ? (
                            <Link href={`/masters/routings/style/${r.style.id}`} className="text-primary hover:underline" title="Open the style page">
                              {forText(r)}
                            </Link>
                          ) : (
                            <span className="text-foreground">{forText(r)}</span>
                          )}
                        </td>
                        <td className="text-xs">
                          <span className="inline-flex items-center gap-1">
                            <Layers size={12} className="text-muted-foreground shrink-0" aria-hidden />
                            {r.fabric ? (
                              <span className="text-foreground truncate" title={itemShade(r.fabric) ? `${r.fabric.name} · ${itemShade(r.fabric)}` : r.fabric.name}>
                                {r.fabric.name}
                                {itemShade(r.fabric) && <span className="text-muted-foreground"> · {itemShade(r.fabric)}</span>}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">No fabric set</span>
                            )}
                          </span>
                        </td>
                        <td>
                          <div className="text-foreground text-sm tabular-nums">{steps.count} {steps.count === 1 ? 'process' : 'processes'}</div>
                          <div className="text-muted-foreground truncate text-[11px]" title={steps.preview}>
                            {steps.preview || '—'}
                          </div>
                        </td>
                        <td>
                          <span className={status.badge}>{status.label}</span>
                          <div className="text-muted-foreground mt-0.5 truncate text-[11px]">{status.sub}</div>
                        </td>
                        <td className="text-xs">
                          {stamp ? (
                            <span className="inline-flex items-start gap-1">
                              <History size={11} className="text-muted-foreground mt-0.5 shrink-0" aria-hidden />
                              <span className="line-clamp-2">{stamp}</span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="text-right">
                          <div className="flex justify-end gap-1">
                            {mayEdit && (
                              <button className="btn-secondary h-7 w-7 shrink-0 p-0" onClick={() => onEdit(r)} disabled={busy} title={`Edit ${r.name}`} aria-label={`Edit ${r.name}`}>
                                <Pencil size={13} />
                              </button>
                            )}
                            <ActionMenu compact label={`Actions for ${r.name}`} items={actions} />
                          </div>
                        </td>
                      </tr>
                      {open && hasSteps && (
                        <tr className={cn(ri === rows.length - 1 && '!border-b-border')}>
                          <td colSpan={COLS} className="bg-secondary/30 !p-2">
                            {/* `100cqw`, not `w-full`: this cell spans a table that scrolls
                              sideways, so a plain `w-full` panel stretches with it — see the
                              same note on the "By style" tab. */}
                            <div className="w-[100cqw]">
                              <StepsPanel routing={r} />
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
  )
}

/** The chips a routing's steps are shown as everywhere: in order, with their checks, outside work and optional flags. */
function StepChips({ routing: r }: { routing: Routing }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-xs">
      {orderedSteps(r).map((s, i) => (
        <li key={s.id ?? s.sequence} className="flex items-center gap-1">
          {i > 0 && <ArrowRight size={12} className="text-muted-foreground shrink-0" aria-hidden />}
          <span className="border-border bg-secondary/60 text-foreground whitespace-nowrap rounded-md border px-2 py-0.5" title={s.instructions ?? undefined}>
            <span className="text-muted-foreground tabular-nums">{s.sequence}.</span> {s.operation?.name ?? 'Process'}
            {s.isQcStep && <span className="text-primary"> (check)</span>}
            {s.execution === 'OUTSOURCED' && <span className="text-muted-foreground"> (outside unit)</span>}
            {s.skip === 'OPTIONAL' && <span className="text-muted-foreground"> (optional)</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Opened: the routing's steps in full, in a panel matching the "By style" tab's own. */
function StepsPanel({ routing: r }: { routing: Routing }) {
  return (
    <RowPanel icon={Route} title="Steps, in order" note={`${r.name} · v${r.version}`}>
      <div className="p-3">
        <StepChips routing={r} />
      </div>
    </RowPanel>
  )
}

/** One routing as a card: the same figures the table's row carries, read top to bottom. */
function RoutingCard({
  routing: r,
  open,
  onToggle,
  busy,
  mayEdit,
  mayDelete,
  onEdit,
  handlers,
}: {
  routing: Routing
  open: boolean
  onToggle: () => void
  busy: boolean
  mayEdit: boolean
  mayDelete: boolean
  onEdit: () => void
  handlers: { onToggleLock: () => void; onToggleActive: () => void; onDelete: () => void }
}) {
  const status = routingStatus(r)
  const steps = stepsPreview(r)
  const stamp = changed(r)
  const actions = routingActions(r, handlers, mayDelete)
  const hasSteps = steps.count > 0

  return (
    <div className="border-border bg-card overflow-hidden rounded-xl border">
      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-foreground truncate text-sm font-medium" title={r.name}>
              {r.name}
            </p>
            <p className="text-muted-foreground mt-0.5 truncate text-[11px]">
              <span className="font-mono">v{r.version}</span>
              {r.isLocked ? ' · locked' : ''}
            </p>
          </div>
          <span className={cn(status.badge, 'shrink-0')}>{status.label}</span>
        </div>

        <div className="border-border/70 mt-2.5 border-t pt-2.5 text-xs">
          <p className="text-foreground">
            {r.style ? (
              <Link href={`/masters/routings/style/${r.style.id}`} className="text-primary hover:underline">
                {forText(r)}
              </Link>
            ) : (
              forText(r)
            )}
          </p>
        </div>

        <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Fabric</dt>
          <dd className="text-foreground min-w-0 truncate">
            {r.fabric ? (
              <>
                {r.fabric.name}
                {itemShade(r.fabric) && <span className="text-muted-foreground"> · {itemShade(r.fabric)}</span>}
              </>
            ) : (
              <span className="text-muted-foreground">No fabric set</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Steps</dt>
          <dd className="text-foreground min-w-0">
            {steps.count} {steps.count === 1 ? 'process' : 'processes'}
            {steps.preview && <span className="text-muted-foreground"> · {steps.preview}</span>}
          </dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd className="text-foreground min-w-0">{status.sub}</dd>
          <dt className="text-muted-foreground">Changed</dt>
          <dd className="text-foreground min-w-0">{stamp ?? <span className="text-muted-foreground">—</span>}</dd>
        </dl>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onToggle}
            disabled={!hasSteps}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
              !hasSteps ? 'text-muted-foreground cursor-not-allowed opacity-50' : 'bg-primary/10 text-primary hover:bg-primary/20',
            )}
            aria-expanded={open}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {open ? 'Hide steps' : 'Show steps'}
          </button>
          <div className="flex items-center gap-1">
            {mayEdit && (
              <button className="btn-secondary h-7 w-7 shrink-0 p-0" onClick={onEdit} disabled={busy} title={`Edit ${r.name}`} aria-label={`Edit ${r.name}`}>
                <Pencil size={13} />
              </button>
            )}
            <ActionMenu label={`Actions for ${r.name}`} items={actions} />
          </div>
        </div>
      </div>

      {open && hasSteps && (
        <div className="border-border bg-secondary/30 border-t p-2">
          <RowPanel icon={Route} title="Steps, in order" note={`v${r.version}`}>
            <div className="p-3">
              <StepChips routing={r} />
            </div>
          </RowPanel>
        </div>
      )}
    </div>
  )
}
