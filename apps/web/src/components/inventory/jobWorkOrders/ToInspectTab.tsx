'use client'

import { Fragment, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertCircle, CalendarDays, ChevronDown, ChevronRight, Clock, ClipboardCheck, Loader2, PackageCheck, RotateCcw, Search, X } from 'lucide-react'
import { can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { Pagination } from '@/components/tables/Pagination'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { RowPanel } from '@/components/tables/RowPanel'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { KpiTile, TONE } from '@/components/dashboard/DashKit'
import { InspectDialog, ReworkDialog } from './InspectDialog'
import { PERIODS, periodRange } from './periods'
import { qty, type ReworkHeld, type ToInspect, type ToInspectLine } from './orderTypes'

/*
 * The To inspect tab of Job Work Out (docs/15 §8.2, Phase 3), laid out as the
 * Orders tab and Job Work In (owner, 15 Dec 2026): the search, the period and
 * the filters; four tiles; one row per receipt waiting for inspection — who,
 * on which challan and order, what came back and what is left to inspect, by
 * unit, and how long it has waited — and, opened, its lines. Below, the pieces
 * an inspection held for rework, waiting to go back to the job worker. The hub
 * reads the list (it also counts it on the tab); this shows it and opens the
 * windows.
 */

type FilterKey = 'worker' | 'process' | 'store'
const FILTER_LABELS: Record<FilterKey, string> = { worker: 'Job worker', process: 'Process', store: 'Store' }
const PAGE = 25
const COLS = 10

/** A day as India counts it (YYYY-MM-DD). */
const istDay = (d: Date | string = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
/** Whole days from a receipt's day to today, both in IST. */
const daysSince = (d: string) => Math.max(0, Math.round((Date.parse(istDay()) - Date.parse(istDay(d))) / 86_400_000))
/** Waiting longer than the setting, counted as the hub's alert counts it (whole 24 hours from the receipt date). */
const isLate = (d: string, waitDays: number) => new Date(d).getTime() < Date.now() - waitDays * 86_400_000

const dash = <span className="text-muted-foreground">—</span>

type Totals = Array<{ unit: string; received: number; inspected: number; toInspect: number; held: number }>

/** Lines added up by unit: never one mixed total. */
function byUnit(lines: Array<{ item: { uom: { symbol: string } | null }; received?: number; inspected?: number; toInspect?: number; held?: number }>): Totals {
  const out = new Map<string, Totals[number]>()
  for (const l of lines) {
    const unit = l.item.uom?.symbol ?? ''
    const t = out.get(unit) ?? { unit, received: 0, inspected: 0, toInspect: 0, held: 0 }
    t.received += l.received ?? 0
    t.inspected += l.inspected ?? 0
    t.toInspect += l.toInspect ?? 0
    t.held += l.held ?? 0
    out.set(unit, t)
  }
  return [...out.values()]
}

/** What is typed, found in one of the row's fields ("unit b" finds ZZTEST JW Unit B). */
const matches = (typed: string, ...fields: Array<string | null | undefined>) => fields.some((f) => !!f && f.toLowerCase().includes(typed))

export function ToInspectTab({
  data,
  loading,
  error,
  waitDays,
  onSaved,
}: {
  data: ToInspect | null
  loading: boolean
  error: string | null
  /** Settings → Job work: a receipt waiting longer than this is flagged (the hub's alert uses it too). */
  waitDays: number
  /** A save went through: the message for the page, and the list read again. */
  onSaved: (message: string) => void
}) {
  const [inspecting, setInspecting] = useState<string | null>(null)
  const [reworking, setReworking] = useState<ReworkHeld[] | null>(null)
  const [search, setSearch] = useState('')
  const [preset, setPreset] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [picked, setPicked] = useState<Partial<Record<FilterKey, string[]>>>({})
  const [only, setOnly] = useState<'' | 'late' | 'rework'>('')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)
  const mayAct = can('inventory', 'create')

  // A receipt to a row, oldest first, as the server lists them.
  const receipts = useMemo(() => {
    const m = new Map<string, ToInspectLine[]>()
    for (const l of data?.lines ?? []) m.set(l.returnId, [...(m.get(l.returnId) ?? []), l])
    return [...m.entries()].map(([returnId, lines]) => ({ returnId, lines, head: lines[0], waited: daysSince(lines[0].returnDate) }))
  }, [data])

  // Rework goes back one store at a time: a receipt and a store to a row.
  const held = useMemo(() => {
    const m = new Map<string, ReworkHeld[]>()
    for (const r of data?.rework ?? []) {
      const k = `${r.returnId}|${r.store.id}`
      m.set(k, [...(m.get(k) ?? []), r])
    }
    return [...m.entries()].map(([key, lines]) => ({ key, lines, head: lines[0] }))
  }, [data])

  /* ── the filters, on the list the hub read ── */
  const facets = useMemo(() => {
    const workers = new Map<string, string>()
    const processes = new Set<string>()
    const stores = new Map<string, string>()
    for (const l of data?.lines ?? []) {
      workers.set(l.jobWorker.id, l.jobWorker.name)
      if (l.process) processes.add(l.process)
      stores.set(l.store.id, l.store.name)
    }
    for (const r of data?.rework ?? []) {
      workers.set(r.jobWorker.id, r.jobWorker.name)
      stores.set(r.store.id, r.store.name)
    }
    const sorted = (m: Map<string, string>): FilterChoice[] => [...m.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
    const out: Record<FilterKey, FilterChoice[]> = {
      worker: sorted(workers),
      process: [...processes].sort().map((p) => ({ value: p, label: p })),
      store: sorted(stores),
    }
    return out
  }, [data])

  const typed = search.trim().toLowerCase()
  const has = (key: FilterKey, value: string | null | undefined) => !(picked[key] ?? []).length || (!!value && (picked[key] ?? []).includes(value))

  const shown = receipts.filter(({ head, lines }) => {
    if (!has('worker', head.jobWorker.id) || !has('process', head.process) || !lines.some((l) => has('store', l.store.id))) return false
    const day = istDay(head.returnDate)
    if ((from && day < from) || (to && day > to)) return false
    if (only === 'late' && !isLate(head.returnDate, waitDays)) return false
    if (only === 'rework' && !lines.some((l) => l.reworkRound > 0)) return false
    return (
      !typed ||
      matches(typed, head.returnNumber, head.jobWorker.name, head.theirChallanNo, head.challanNumber, head.order?.orderNumber, head.process, ...lines.flatMap((l) => [l.item.name, l.item.code, l.store.name]))
    )
  })
  const heldShown = held.filter(
    ({ head, lines }) =>
      has('worker', head.jobWorker.id) &&
      has('store', head.store.id) &&
      (!typed || matches(typed, head.returnNumber, head.jobWorker.name, head.order?.orderNumber, head.store.name, ...lines.flatMap((l) => [l.item.name, l.item.code]))),
  )

  const pages = Math.max(1, Math.ceil(shown.length / PAGE))
  const current = Math.min(page, pages)
  const onPage = shown.slice((current - 1) * PAGE, current * PAGE)

  const setFilter = (key: FilterKey, next: string[]) => {
    setPicked((p) => ({ ...p, [key]: next }))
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
    setOnly('')
    pickPreset('all')
  }
  const toggleOnly = (o: 'late' | 'rework') => {
    setOnly(only === o ? '' : o)
    setPage(1)
  }
  const chips = (Object.keys(picked) as FilterKey[]).flatMap((key) =>
    (picked[key] ?? []).map((value) => ({ key, value, text: `${FILTER_LABELS[key]}: ${facets[key].find((c) => c.value === value)?.label ?? value}` })),
  )
  const narrowed = Boolean(typed || from || to || chips.length || only)

  const late = receipts.filter((r) => isLate(r.head.returnDate, waitDays)).length
  const backFromRework = receipts.filter((r) => r.lines.some((l) => l.reworkRound > 0)).length
  const workers = new Set(receipts.map((r) => r.head.jobWorker.id)).size

  if (error && !data) return <div className="glass-card p-4 text-sm text-red-400">{error}</div>
  if (!data) return <p className="glass-card p-4 text-sm text-muted-foreground">{loading ? 'Loading...' : 'Nothing to show.'}</p>

  /** A figure stacked by unit, one line each. */
  const stack = (totals: Totals, cell: (t: Totals[number]) => ReactNode) => (
    <div className="space-y-0.5">
      {totals.map((t) => (
        <div key={t.unit} className="whitespace-nowrap">
          {cell(t)}
        </div>
      ))}
    </div>
  )
  const withUnit = (n: number, unit: string) => (
    <>
      {qty(n)} <span className="text-xs font-normal text-muted-foreground">{unit}</span>
    </>
  )
  const roundText = (l: ToInspectLine) => (l.reworkRound > 0 ? `Back from round ${l.reworkRound}` : 'First time')

  const filterBar = (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            placeholder="Search receipt, job worker, challan, order, item..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            aria-label="Search receipts"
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
            title="Received from"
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
            title="Received up to"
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
          <FilterMenu key={key} label={FILTER_LABELS[key]} choices={facets[key]} selected={picked[key] ?? []} onChange={(next) => setFilter(key, next)} />
        ))}
        {loading && <Loader2 size={15} className="animate-spin text-muted-foreground" />}
      </div>
      {narrowed && (
        <div className="flex flex-wrap items-center gap-1.5">
          {only && (
            <button
              type="button"
              onClick={() => setOnly('')}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
            >
              {only === 'late' ? `Waiting over ${waitDays} days` : 'Back from rework'} <X size={11} />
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
            {shown.length} of {receipts.length} {receipts.length === 1 ? 'receipt' : 'receipts'}
          </span>
        </div>
      )}
    </div>
  )

  return (
    <div className="space-y-3">
      {/* The search, the period and the dropdowns. Raised so an open dropdown lies over the tiles. */}
      <div className="glass-card relative z-30 p-0">{filterBar}</div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          compact
          icon={ClipboardCheck}
          tone={TONE.teal}
          label="To inspect"
          value={String(receipts.length)}
          sub={`${receipts.length === 1 ? 'receipt' : 'receipts'} · ${workers} ${workers === 1 ? 'job worker' : 'job workers'}${narrowed ? ' · click to show all' : ''}`}
          onClick={clearAll}
          title="Clear every filter"
        />
        <KpiTile
          compact
          icon={Clock}
          tone={TONE.rose}
          label={`Waiting over ${waitDays} days`}
          value={String(late)}
          valueClass={late ? 'text-red-500' : 'text-foreground'}
          sub={only === 'late' ? 'showing only these · click to show all' : 'set in Settings → Job work'}
          onClick={() => toggleOnly('late')}
          active={only === 'late'}
        />
        <KpiTile
          compact
          icon={PackageCheck}
          tone={TONE.violet}
          label="Back from rework"
          value={String(backFromRework)}
          sub={only === 'rework' ? 'showing only these · click to show all' : 'receipts with reworked pieces'}
          onClick={() => toggleOnly('rework')}
          active={only === 'rework'}
        />
        <KpiTile
          compact
          icon={RotateCcw}
          tone={TONE.amber}
          label="Held for rework"
          value={String(held.length)}
          sub="waiting to go back · listed below"
          onClick={() => document.getElementById('held-for-rework')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        />
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="flex-1 text-sm text-red-400">{error}</p>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {shown.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">
              {narrowed ? 'No receipt matches that.' : 'Nothing waits for inspection. What comes back on an order that is inspected waits here until it is checked.'}
            </p>
          </div>
        ) : (
          <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {/* A size container, so "What came back" can be exactly as wide as the list on screen (100cqw). */}
            <ScrollableTable className="[container-type:inline-size]">
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th style={{ width: 30 }} />
                    <th className="whitespace-nowrap">Receipt No</th>
                    <th className="whitespace-nowrap">Received On</th>
                    <th className="whitespace-nowrap">Job Worker</th>
                    <th className="whitespace-nowrap">Challan</th>
                    <th className="whitespace-nowrap">Order</th>
                    <th className="whitespace-nowrap">Items</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Received
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      To Inspect
                    </th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {onPage.map(({ returnId, lines, head, waited }, i) => {
                    const expanded = openId === returnId
                    const toggle = () => setOpenId(expanded ? null : returnId)
                    const totals = byUnit(lines)
                    const names = [...new Set(lines.map((l) => l.item.name))]
                    const stores = [...new Set(lines.map((l) => l.store.name))]
                    const rounds = [...new Set(lines.filter((l) => l.reworkRound > 0).map(roundText))]
                    const noMore = lines.some((l) => !l.reworkAllowed)
                    const overdue = isLate(head.returnDate, waitDays)
                    return (
                      <Fragment key={returnId}>
                        <tr data-row tabIndex={i === 0 ? 0 : -1}>
                          <td>
                            <button
                              type="button"
                              className="btn-ghost p-1"
                              onClick={toggle}
                              aria-label={`${expanded ? 'Hide' : 'Show'} what came back on ${head.returnNumber}`}
                              aria-expanded={expanded}
                              data-row-open
                            >
                              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          </td>
                          <td className="whitespace-nowrap">
                            <span className="font-mono text-xs font-semibold text-foreground">{head.returnNumber}</span>
                          </td>
                          <td className="whitespace-nowrap" title={overdue ? `Waiting longer than ${waitDays} days (Settings → Job work)` : undefined}>
                            <div className="text-xs">{formatDate(head.returnDate)}</div>
                            <div className={`text-[11px] ${overdue ? 'font-semibold text-red-500' : 'text-muted-foreground'}`}>
                              {waited === 0 ? 'came today' : `waiting ${waited} ${waited === 1 ? 'day' : 'days'}`}
                            </div>
                          </td>
                          <td className="whitespace-nowrap text-sm">{head.jobWorker.name}</td>
                          <td className="whitespace-nowrap">
                            <div className="font-mono text-xs" title="Our challan the goods went out on">
                              {head.challanNumber}
                            </div>
                            <div className="text-[11px] text-muted-foreground" title="The job worker's own challan, sent with the goods">
                              theirs: <span className="font-mono">{head.theirChallanNo ?? 'none'}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap">
                            {head.order ? (
                              <Link href={`/inventory/job-work/orders/${head.order.id}`} className="font-mono text-xs text-foreground hover:underline">
                                {head.order.orderNumber}
                              </Link>
                            ) : (
                              dash
                            )}
                            <div className="text-[11px] text-muted-foreground">{head.process ?? 'no process'}</div>
                          </td>
                          <td className="min-w-[160px]">
                            <button type="button" className="block w-full text-left hover:text-teal-500" onClick={toggle} title={names.join('\n')}>
                              <div className="max-w-[190px] truncate text-sm font-medium">{names.join(', ')}</div>
                              <div className="max-w-[190px] truncate text-[11px] text-muted-foreground">
                                {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {stores.join(', ')}
                                {rounds.length > 0 && <span className="font-medium text-violet-600"> · {rounds.join(', ')}</span>}
                              </div>
                            </button>
                            {noMore && <span className="badge-warning mt-0.5 inline-block">No more rework</span>}
                          </td>
                          <td className="text-right tabular-nums">{stack(totals, (t) => withUnit(t.received, t.unit))}</td>
                          <td className="text-right tabular-nums">
                            {stack(totals, (t) => (
                              <>
                                <span className="font-semibold">{withUnit(t.toInspect, t.unit)}</span>
                                {t.inspected > 0.0005 && <span className="block text-[11px] text-muted-foreground">{qty(t.inspected)} inspected</span>}
                              </>
                            ))}
                          </td>
                          <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                            {mayAct && (
                              <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => setInspecting(returnId)} aria-label={`Inspect ${head.returnNumber}`}>
                                <ClipboardCheck size={13} /> Inspect
                              </button>
                            )}
                          </td>
                        </tr>

                        {expanded && (
                          <tr>
                            <td colSpan={COLS} className="bg-secondary/40 !p-0">
                              <div className="sticky left-0 px-2 pb-2" style={{ width: '100cqw' }}>
                                <RowPanel
                                  icon={PackageCheck}
                                  title="What came back"
                                  note={`${lines.length} ${lines.length === 1 ? 'line' : 'lines'} on ${head.returnNumber}${head.process ? ` · ${head.process}` : ''}${head.checks.length ? ` · checks: ${head.checks.join(', ')}` : ''}`}
                                >
                                  <table className="subtable subtable-grid w-full">
                                    <thead className="sticky top-0 z-10">
                                      <tr>
                                        <th className="text-right">#</th>
                                        <th>Code</th>
                                        <th>Item</th>
                                        <th>Store</th>
                                        <th className="text-right">Received</th>
                                        <th className="text-right">Inspected</th>
                                        <th className="text-right">To inspect</th>
                                        <th>Unit</th>
                                        <th>Round</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {lines.map((l, k) => (
                                        <tr key={l.returnLineId}>
                                          <td className="text-right tabular-nums text-muted-foreground">{k + 1}</td>
                                          <td className="whitespace-nowrap font-mono text-xs">{l.item.code}</td>
                                          <td className="min-w-[160px]">
                                            <Link href={`/inventory/stock/${l.item.id}`} className="font-medium text-foreground hover:text-teal-500">
                                              {l.item.name}
                                            </Link>
                                          </td>
                                          <td className="whitespace-nowrap">{l.store.name}</td>
                                          <td className="text-right tabular-nums">{qty(l.received)}</td>
                                          <td className="text-right tabular-nums">{l.inspected ? qty(l.inspected) : dash}</td>
                                          <td className="text-right font-semibold tabular-nums">{qty(l.toInspect)}</td>
                                          <td className="text-muted-foreground">{l.item.uom?.symbol ?? ''}</td>
                                          <td className="whitespace-nowrap">
                                            {roundText(l)}
                                            {!l.reworkAllowed && <span className="badge-warning ml-1.5">No more rework</span>}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </RowPanel>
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
      {pages > 1 && <Pagination page={current} pages={pages} onPageChange={setPage} />}

      {/* What an inspection sent to rework, waiting to go back to the job worker. */}
      <div id="held-for-rework" className="glass-card scroll-mt-4 overflow-hidden p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <RotateCcw size={16} className="text-primary" />
          <h2 className="text-sm font-semibold">Held for rework</h2>
          <span className="text-xs text-muted-foreground">
            {heldShown.length} {heldShown.length === 1 ? 'lot' : 'lots'} waiting to go back to the job worker
          </span>
        </div>
        {heldShown.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {held.length ? 'No lot held for rework matches that.' : 'Nothing is held for rework. Pieces an inspection sends to rework wait here until they go back to the job worker.'}
          </p>
        ) : (
          <ScrollableTable>
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th className="whitespace-nowrap">Receipt No</th>
                  <th className="whitespace-nowrap">Job Worker</th>
                  <th className="whitespace-nowrap">Order</th>
                  <th className="whitespace-nowrap">Items</th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                    Held
                  </th>
                  <th className="whitespace-nowrap">Store</th>
                  <th className="whitespace-nowrap">Goes Back As</th>
                  <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {heldShown.map(({ key, lines, head }) => (
                  <tr key={key}>
                    <td className="whitespace-nowrap">
                      <span className="font-mono text-xs font-semibold text-foreground">{head.returnNumber}</span>
                    </td>
                    <td className="whitespace-nowrap text-sm">{head.jobWorker.name}</td>
                    <td className="whitespace-nowrap">
                      {head.order ? (
                        <Link href={`/inventory/job-work/orders/${head.order.id}`} className="font-mono text-xs text-foreground hover:underline">
                          {head.order.orderNumber}
                        </Link>
                      ) : (
                        dash
                      )}
                    </td>
                    <td className="min-w-[200px] text-sm">
                      {lines.map((l) => (
                        <div key={l.returnLineId} className="truncate">
                          <span className="font-medium">{l.item.name}</span> <span className="font-mono text-[11px] text-muted-foreground">{l.item.code}</span>
                        </div>
                      ))}
                    </td>
                    <td className="text-right font-semibold tabular-nums">{stack(byUnit(lines), (t) => withUnit(t.held, t.unit))}</td>
                    <td className="whitespace-nowrap text-sm">{head.store.name}</td>
                    <td className="whitespace-nowrap text-xs">Rework round {Math.max(...lines.map((l) => l.nextRound))}</td>
                    <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                      {mayAct && (
                        <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setReworking(lines)}>
                          <RotateCcw size={13} /> Send back for rework
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </div>

      {inspecting && (
        <InspectDialog
          returnIds={[inspecting]}
          lines={data.lines}
          onClose={() => setInspecting(null)}
          onSaved={(m) => {
            setInspecting(null)
            onSaved(m)
          }}
        />
      )}
      {reworking && (
        <ReworkDialog
          lines={reworking}
          onClose={() => setReworking(null)}
          onSaved={(m) => {
            setReworking(null)
            onSaved(m)
          }}
        />
      )}
    </div>
  )
}
