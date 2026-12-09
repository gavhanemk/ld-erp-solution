'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle, ArrowLeftRight, Boxes, CheckCircle2, Factory, FileCheck2, History, IndianRupee, PackageCheck,
  RefreshCw, Scale, ShoppingBag, ShoppingCart, Table2, Truck, Users, Wallet, Warehouse,
} from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { DashCard, TONE, inr } from '@/components/dashboard/DashKit'
import { ApprovalsPanel, LiveFeed, useApprovals } from './HomePanels'
import { MadeVsTarget, MoneyInOut, OrdersInOut } from './HomeBars'
import type { Ageing, Check, HomeData, Partner } from './types'
import { itemShade } from '@/lib/items'

/**
 * The home screen, numbers first (9 Dec 2026, the owner).
 *
 * What needs doing today, then eight figures against the period before, the
 * period in one table, three charts that each say their point in a sentence,
 * and small tables for the detail. Where things stand is as of now; what
 * moved is for the chosen period. Every figure opens the screen behind it,
 * and a module this role may not see is left out rather than shown at nought.
 */

const PERIODS = [
  { days: 7, label: '7D' },
  { days: 30, label: '30D' },
  { days: 90, label: '90D' },
  { days: 365, label: '1Y' },
]

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`
const pcs = (n: number) => `${Math.round(n).toLocaleString('en-IN')} pcs`
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—')

const TONE_HEX: Record<Check['tone'], string> = { rose: TONE.rose, amber: TONE.amber, violet: TONE.violet, blue: TONE.blue }
const TONE_ORDER: Record<Check['tone'], number> = { rose: 0, amber: 1, violet: 2, blue: 3 }

/**
 * Up or down on the period before, as a small tag. `good` says which way is
 * good news: more sales is, more buying is neither. Ten times or more reads
 * "12×" rather than a four-figure percentage; nothing before, a dash.
 */
function ChangeTag({ change, good = 'up' }: { change: number | null; good?: 'up' | 'none' }) {
  if (change == null) return <span className="text-muted-foreground">—</span>
  const pct = Math.round(Math.abs(change) * 100)
  const up = change >= 0
  const tone =
    good === 'none' || pct === 0 ? 'bg-secondary text-muted-foreground' : up ? 'bg-emerald-500/10 text-emerald-500' : 'bg-rose-500/10 text-rose-500'
  const text = pct === 0 ? '±0%' : `${up ? '▲' : '▼'} ${pct >= 1000 ? `${Math.round(change + 1)}×` : `${pct}%`}`
  return <span className={`inline-flex rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold tabular-nums ${tone}`}>{text}</span>
}

/** What needs doing, as a small tag: red when late, amber when due. */
function ActionTag({ text, tone }: { text: string; tone: 'rose' | 'amber' }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium ${
        tone === 'rose' ? 'bg-rose-500/10 text-rose-500' : 'bg-amber-500/10 text-amber-600'
      }`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
      {text}
    </span>
  )
}

/** One key figure: what it is, the number, a line under it, and against the period before. */
function Figure({
  icon: Icon,
  tone,
  label,
  value,
  sub,
  foot,
  href,
  alert = false,
}: {
  icon: React.ElementType
  tone: string
  label: string
  value: string
  sub: React.ReactNode
  foot: React.ReactNode
  href: string
  alert?: boolean
}) {
  return (
    <Link href={href} className="glass-card group flex min-w-0 flex-col rounded-xl p-4 transition-all hover:border-primary/40 hover:shadow-md">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${tone}18`, color: tone }}>
          <Icon size={15} />
        </span>
      </div>
      <p className={`mt-1 truncate text-2xl font-semibold tabular-nums tracking-tight ${alert ? 'text-rose-500' : 'text-foreground'}`}>{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
      <div className="mt-auto flex items-center gap-1.5 truncate border-t border-border/60 pt-2 text-[11px] text-muted-foreground" style={{ marginTop: 10 }}>
        {foot}
      </div>
    </Link>
  )
}

/** A small table: a heading band, a line under every row, figures on one line, an optional total. */
function MiniTable({
  heads,
  rows,
  total,
  empty,
}: {
  heads: Array<{ label: React.ReactNode; right?: boolean }>
  rows: React.ReactNode[][]
  total?: React.ReactNode[]
  empty: string
}) {
  if (!rows.length) return <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>
  const cell = (i: number) => `px-3 py-2 ${heads[i]?.right ? 'whitespace-nowrap text-right tabular-nums' : 'text-left'} ${i === 0 ? 'w-full max-w-0' : ''}`
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr className="bg-secondary/70 text-[10.5px] uppercase tracking-wider text-muted-foreground">
            {heads.map((h, i) => (
              <th key={i} className={`${cell(i)} border-b border-border font-semibold`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="text-foreground transition-colors hover:bg-secondary/40">
              {r.map((c, i) => (
                <td key={i} className={`${cell(i)} ${ri < rows.length - 1 || total ? 'border-b border-border/60' : ''}`}>
                  {i === 0 ? <div className="truncate">{c}</div> : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot>
            <tr className="bg-secondary/50 font-semibold text-foreground">
              {total.map((c, i) => (
                <td key={i} className={cell(i)}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

const AGE_LABEL: Record<string, string> = {
  notDue: 'Not yet due',
  d30: '1 – 30 days',
  d60: '31 – 60 days',
  d90: '61 – 90 days',
  older: 'Over 90 days',
}

/**
 * What customers owe us and what we owe suppliers, side by side, by how far
 * past the due date: an amount and how many invoices or bills in each, the
 * overdue part on its own line, then the total.
 */
function OutstandingTable({ receivable, payable }: { receivable: Ageing; payable: Ageing }) {
  if (!receivable.total && !payable.total)
    return <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">Nothing outstanding — every invoice and bill is settled.</p>
  const pick = (a: Ageing, key: string) => a.buckets.find((b) => b.key === key) ?? { key, label: key, value: 0, count: 0 }
  const keys = receivable.buckets.map((b) => b.key)
  const overdue = (a: Ageing) => {
    const late = a.buckets.filter((b) => b.key !== 'notDue')
    return { value: late.reduce((t, b) => t + b.value, 0), count: late.reduce((t, b) => t + b.count, 0) }
  }
  const amount = (v: number, late = false) =>
    v ? <span className={`tabular-nums ${late ? 'text-rose-500' : 'text-foreground'}`}>{inr(v)}</span> : <span className="text-muted-foreground">—</span>
  const count = (n: number) => (n ? <span className="tabular-nums text-muted-foreground">{n.toLocaleString('en-IN')}</span> : <span className="text-muted-foreground">—</span>)
  const th = 'border-b border-border px-3 py-2 font-semibold'
  const td = 'border-b border-border/60 px-3 py-2'
  const rOver = overdue(receivable)
  const pOver = overdue(payable)
  const totalCount = (a: Ageing) => a.buckets.reduce((t, b) => t + b.count, 0)
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[440px] border-separate border-spacing-0 text-[13px]">
        <thead className="bg-secondary/70 text-[10.5px] uppercase tracking-wider text-muted-foreground">
          <tr>
            <th rowSpan={2} className={`${th} border-r text-left align-bottom`}>
              Past due date
            </th>
            <th colSpan={2} className="border-b border-r border-border px-3 pb-1.5 pt-2 text-center font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: TONE.emerald }} />
                Customers owe us
              </span>
            </th>
            <th colSpan={2} className="border-b border-border px-3 pb-1.5 pt-2 text-center font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: TONE.rose }} />
                We owe suppliers
              </span>
            </th>
          </tr>
          <tr>
            <th className={`${th} text-right`}>Amount</th>
            <th className={`${th} border-r text-right`}>Invoices</th>
            <th className={`${th} text-right`}>Amount</th>
            <th className={`${th} text-right`}>Bills</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => {
            const r = pick(receivable, key)
            const p = pick(payable, key)
            const late = key !== 'notDue'
            return (
              <tr key={key} className="transition-colors hover:bg-secondary/40">
                <td className={`${td} border-r border-r-border text-foreground`}>{AGE_LABEL[key] ?? r.label}</td>
                <td className={`${td} text-right`}>{amount(r.value, late)}</td>
                <td className={`${td} border-r border-r-border text-right`}>{count(r.count)}</td>
                <td className={`${td} text-right`}>{amount(p.value, late)}</td>
                <td className={`${td} text-right`}>{count(p.count)}</td>
              </tr>
            )
          })}
          <tr className="bg-rose-500/5 font-medium">
            <td className={`${td} border-r border-r-border text-rose-500`}>Overdue</td>
            <td className={`${td} text-right`}>{amount(rOver.value, true)}</td>
            <td className={`${td} border-r border-r-border text-right`}>{count(rOver.count)}</td>
            <td className={`${td} text-right`}>{amount(pOver.value, true)}</td>
            <td className={`${td} text-right`}>{count(pOver.count)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr className="bg-secondary/50 font-semibold text-foreground">
            <td className="border-r border-border px-3 py-2">Total outstanding</td>
            <td className="px-3 py-2 text-right tabular-nums">{inr(receivable.total)}</td>
            <td className="border-r border-border px-3 py-2 text-right tabular-nums">{totalCount(receivable).toLocaleString('en-IN')}</td>
            <td className="px-3 py-2 text-right tabular-nums">{inr(payable.total)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{totalCount(payable).toLocaleString('en-IN')}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

export function HomeDashboard() {
  const [data, setData] = useState<HomeData | null>(null)
  const [days, setDays] = useState(30)
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const approvals = useApprovals()

  // The period the address asked for, read once.
  useEffect(() => {
    const d = Number(new URLSearchParams(window.location.search).get('days'))
    if (PERIODS.some((p) => p.days === d)) setDays(d)
    setReady(true)
  }, [])

  const latest = useRef(0)
  const load = useCallback(
    async (quiet = false) => {
      const id = ++latest.current
      if (!quiet) setLoading(true)
      try {
        const res = await api.get<{ data: HomeData }>(`/dashboard/overview?days=${days}`)
        if (id !== latest.current) return
        setData(res.data)
        setError(null)
      } catch (err) {
        if (id !== latest.current) return
        setError(err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?')
      } finally {
        if (id === latest.current) setLoading(false)
      }
    },
    [days],
  )

  useEffect(() => {
    if (!ready) return
    void load()
    window.history.replaceState(null, '', `${window.location.pathname}?days=${days}`)
    // The floor and the stores key in all day, so a screen left open goes
    // stale quickly. A quiet refresh every minute, without the page dimming.
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      void load(true)
      void approvals.reload()
    }, 60_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, load])

  const refresh = () => {
    void load()
    void approvals.reload()
  }

  const periodWords = days === 365 ? 'the last year' : `the last ${days} days`
  const beforeWords = days === 365 ? 'the year before' : `the ${days} days before`
  const updated = data ? new Date(data.generatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="page-title">Dashboard</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">LD Cotton Mills in figures · what moved over {periodWords}, against {beforeWords}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs text-muted-foreground shadow-sm" title="Refreshes itself every minute">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          Live{updated ? ` · ${updated}` : ''}
        </span>
        <div className="flex rounded-lg border border-border bg-card p-0.5 shadow-sm" role="tablist" aria-label="Period">
          {PERIODS.map((p) => (
            <button
              key={p.days}
              type="button"
              role="tab"
              aria-selected={days === p.days}
              onClick={() => setDays(p.days)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                days === p.days ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button className="btn-ghost h-9" onClick={refresh} disabled={loading} title="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
    </div>
  )

  if (!data)
    return (
      <div className="space-y-5">
        {header}
        {error ? (
          <ErrorBox text={error} />
        ) : (
          <>
            <div className="glass-card h-12 animate-pulse rounded-xl" />
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="glass-card h-32 animate-pulse rounded-xl" />
              ))}
            </div>
            <div className="glass-card h-72 animate-pulse rounded-xl" />
          </>
        )}
      </div>
    )

  const { sales: s, purchase: p, inventory: inv, production: pr, money: m } = data
  const range = `from=${data.period.from}&to=${data.period.to}`
  const versus = (change: number | null, now: number, previous: number, fmt: (v: number) => string, good: 'up' | 'none' = 'up') =>
    previous ? (
      <>
        <ChangeTag change={change} good={good} />
        <span className="truncate">vs {fmt(previous)} in {beforeWords}</span>
      </>
    ) : (
      <span className="truncate">{now ? `Nothing in ${beforeWords}` : `None now or in ${beforeWords}`}</span>
    )
  const count = (v: number) => v.toLocaleString('en-IN')

  /* ── what needs doing: the checks that are not clear, and the approvals queue ── */
  const checks: Check[] = [
    ...(approvals.approvals
      ? [
          {
            key: 'approvals',
            module: 'approvals' as const,
            label: 'Waiting for approval',
            clear: 'Nothing is waiting for approval',
            count: approvals.approvals.length,
            value: null,
            tone: 'violet' as const,
            href: null,
          },
        ]
      : []),
    ...data.checks,
  ]
  const openChecks = checks.filter((c) => c.count > 0).sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || b.count - a.count)
  const clearCount = checks.length - openChecks.length
  const toApprovals = () => document.getElementById('approvals')?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  /* ── the eight figures, in the order the mill works ── */
  const figures: React.ReactNode[] = []
  if (s)
    figures.push(
      <Figure
        key="booked"
        icon={ShoppingCart}
        tone={TONE.blue}
        label="Sales booked"
        value={inr(s.booked.value)}
        sub={`${plural(s.booked.orders, 'order')} · ${pcs(s.booked.pieces)}`}
        foot={versus(s.booked.change, s.booked.value, s.booked.previous, inr)}
        href={`/sales/orders?${range}`}
      />,
      <Figure
        key="dispatched"
        icon={Truck}
        tone={TONE.teal}
        label="Dispatched"
        value={inr(s.dispatched.value)}
        sub={`${pcs(s.dispatched.pieces)} sent out`}
        foot={versus(s.dispatched.change, s.dispatched.value, s.dispatched.previous, inr)}
        href={`/sales/challan?tab=challans&${range}`}
      />,
      <Figure
        key="book"
        icon={PackageCheck}
        tone={TONE.violet}
        label="Order book (open now)"
        value={inr(s.openValue)}
        sub={plural(s.openOrders, 'open order')}
        foot={
          s.late ? (
            <span className="font-semibold text-rose-500">{s.late} past delivery date</span>
          ) : s.dueWeek ? (
            <span>{s.dueWeek} due this week</span>
          ) : (
            <span>Nothing late</span>
          )
        }
        href="/sales/orders"
      />,
    )
  if (pr)
    figures.push(
      <Figure
        key="made"
        icon={Factory}
        tone={TONE.orange}
        label="Pieces made"
        value={pr.made.pieces.toLocaleString('en-IN')}
        sub={pr.today.target ? `Today ${pr.today.achieved.toLocaleString('en-IN')} of ${pr.today.target.toLocaleString('en-IN')} target` : `Today ${pcs(pr.today.achieved)} · no target set`}
        foot={versus(pr.made.change, pr.made.pieces, pr.made.previous, count)}
        href="/production/floor"
      />,
    )
  if (p)
    figures.push(
      <Figure
        key="ordered"
        icon={ShoppingBag}
        tone={TONE.sky}
        label="Purchases ordered"
        value={inr(p.ordered.value)}
        sub={`${plural(p.ordered.orders, 'PO', 'POs')} · ${inr(p.received)} received`}
        foot={versus(p.ordered.change, p.ordered.value, p.ordered.previous, inr, 'none')}
        href="/purchase/orders"
      />,
    )
  if (inv)
    figures.push(
      <Figure
        key="stock"
        icon={Warehouse}
        tone={TONE.emerald}
        label="Stock value (now)"
        value={inr(inv.stockValue)}
        sub={plural(inv.items, 'item')}
        foot={inv.toReorder ? <span className="font-semibold text-amber-500">{inv.toReorder} to reorder</span> : <span>Nothing below reorder level</span>}
        href="/inventory/dashboard"
      />,
    )
  if (m)
    figures.push(
      <Figure
        key="collect"
        icon={IndianRupee}
        tone={TONE.teal}
        label="To collect"
        value={inr(m.receivable.total)}
        sub={`Collected ${inr(m.collected.value)} in the period`}
        foot={m.receivable.overdue ? <span className="font-semibold text-rose-500">{inr(m.receivable.overdue)} overdue</span> : <span>Nothing overdue</span>}
        href="/sales/payments"
      />,
      <Figure
        key="pay"
        icon={Wallet}
        tone={TONE.rose}
        label="To pay"
        value={inr(m.payable.total)}
        sub={`Paid ${inr(m.paid.value)} in the period`}
        foot={
          m.payable.overdue ? (
            <span className="font-semibold text-rose-500">{inr(m.payable.overdue)} overdue</span>
          ) : m.payable.dueWeek ? (
            <span>{inr(m.payable.dueWeek)} due this week</span>
          ) : (
            <span>Nothing due this week</span>
          )
        }
        href="/reports/supplier-outstanding"
      />,
    )

  /* ── the period in one table ── */
  type Cell = { value: string; sub?: string }
  type Row = {
    area: string
    what: string
    href: string
    now?: Cell
    prev?: string
    change?: React.ReactNode
    open?: Cell
    /** What needs doing now. A watched row with nothing to do reads "Clear"; any other row, a dash. */
    action?: { text: string; tone: 'rose' | 'amber' }
    watched?: boolean
  }
  const late = (text: string) => ({ text, tone: 'rose' as const })
  const soon = (text: string) => ({ text, tone: 'amber' as const })
  const rows: Row[] = []
  if (s)
    rows.push(
      {
        area: 'Sales',
        what: 'Orders booked',
        href: `/sales/orders?${range}`,
        now: { value: inr(s.booked.value), sub: `${plural(s.booked.orders, 'order')} · ${pcs(s.booked.pieces)}` },
        prev: inr(s.booked.previous),
        change: <ChangeTag change={s.booked.change} />,
        open: { value: inr(s.openValue), sub: plural(s.openOrders, 'open order') },
        action: s.late ? late(`${plural(s.late, 'order')} late`) : s.drafts ? soon(plural(s.drafts, 'draft')) : undefined,
        watched: true,
      },
      {
        area: 'Sales',
        what: 'Dispatched',
        href: `/sales/challan?tab=challans&${range}`,
        now: { value: inr(s.dispatched.value), sub: pcs(s.dispatched.pieces) },
        prev: inr(s.dispatched.previous),
        change: <ChangeTag change={s.dispatched.change} />,
        action: s.dueWeek ? soon(`${plural(s.dueWeek, 'order')} due this week`) : undefined,
        watched: true,
      },
    )
  if (s && m)
    rows.push({
      area: 'Sales',
      what: 'Invoiced',
      href: '/sales/invoices',
      now: { value: inr(m.invoiced.value) },
      prev: inr(m.invoiced.previous),
      change: <ChangeTag change={m.invoiced.change} />,
    })
  if (p)
    rows.push(
      {
        area: 'Purchase',
        what: 'Ordered',
        href: '/purchase/orders',
        now: { value: inr(p.ordered.value), sub: plural(p.ordered.orders, 'PO', 'POs') },
        prev: inr(p.ordered.previous),
        change: <ChangeTag change={p.ordered.change} good="none" />,
        open: { value: inr(p.openValue), sub: `to arrive · ${plural(p.openOrders, 'PO', 'POs')}` },
        action: p.late ? late(`${plural(p.late, 'PO', 'POs')} late · ${inr(p.lateValue)}`) : p.drafts ? soon(plural(p.drafts, 'draft')) : undefined,
        watched: true,
      },
      {
        area: 'Purchase',
        what: 'Goods received',
        href: '/purchase/grn',
        now: { value: inr(p.received) },
        open: p.unbilledValue ? { value: inr(p.unbilledValue), sub: 'received, not billed' } : undefined,
        action: p.unbilled ? soon(`${plural(p.unbilled, 'PO', 'POs')} to bill`) : undefined,
        watched: true,
      },
    )
  if (pr)
    rows.push({
      area: 'Production',
      what: 'Pieces made',
      href: '/production/floor',
      now: { value: pcs(pr.made.pieces) },
      prev: pcs(pr.made.previous),
      change: <ChangeTag change={pr.made.change} />,
      open: { value: plural(pr.activeOrders, 'MO', 'MOs'), sub: 'running' },
      action: pr.lateOrders ? late(`${plural(pr.lateOrders, 'MO', 'MOs')} late`) : undefined,
      watched: true,
    })
  if (inv)
    rows.push(
      {
        area: 'Stores',
        what: 'Stock in',
        href: '/inventory/dashboard',
        now: { value: inr(inv.period.inValue) },
        open: { value: inr(inv.stockValue), sub: 'in stock' },
        action: inv.toReorder ? soon(`${plural(inv.toReorder, 'item')} to reorder`) : undefined,
        watched: true,
      },
      {
        area: 'Stores',
        what: 'Stock out',
        href: '/inventory/dashboard',
        now: { value: inr(inv.period.outValue) },
      },
      {
        area: 'Stores',
        what: 'Requisitions',
        href: '/inventory/requisitions',
        open: { value: plural(inv.mrPending + inv.mrToIssue, 'requisition'), sub: `${inv.mrPending} to approve · ${inv.mrToIssue} to issue` },
        action: inv.mrPending + inv.mrToIssue ? soon(`${inv.mrPending + inv.mrToIssue} waiting`) : undefined,
        watched: true,
      },
      {
        area: 'Stores',
        what: 'Out at job workers',
        href: '/inventory/job-work',
        open: { value: plural(inv.jobWorkOpen, 'challan'), sub: 'still out' },
        action: inv.jobWorkLate ? late(`${inv.jobWorkLate} past return date`) : undefined,
        watched: true,
      },
    )
  if (m)
    rows.push(
      {
        area: 'Money',
        what: 'Collected',
        href: `/sales/payments?tab=receipts&${range}`,
        now: { value: inr(m.collected.value) },
        prev: inr(m.collected.previous),
        change: <ChangeTag change={m.collected.change} />,
        open: { value: inr(m.receivable.total), sub: 'to collect' },
        action: m.receivable.overdue ? late(`${inr(m.receivable.overdue)} overdue`) : undefined,
        watched: true,
      },
      {
        area: 'Money',
        what: 'Paid',
        href: '/purchase/payments',
        now: { value: inr(m.paid.value) },
        prev: inr(m.paid.previous),
        change: <ChangeTag change={m.paid.change} good="none" />,
        open: { value: inr(m.payable.total), sub: 'to pay' },
        action: m.payable.overdue ? late(`${inr(m.payable.overdue)} overdue`) : m.payable.dueWeek ? soon(`${inr(m.payable.dueWeek)} due this week`) : undefined,
        watched: true,
      },
    )
  const nowHead = days === 365 ? 'Last year' : `Last ${days} days`
  const beforeHead = days === 365 ? 'Year before' : `${days} days before`
  const figure = (c?: Cell) =>
    c ? (
      <>
        <span className="block font-semibold tabular-nums text-foreground">{c.value}</span>
        {c.sub && <span className="block text-[11px] text-muted-foreground">{c.sub}</span>}
      </>
    ) : (
      <span className="text-muted-foreground">—</span>
    )

  /* ── partners as a small table ── */
  const partnerRows = (list: Partner[], whole: number) =>
    list.slice(0, 6).map((x, i) => [
      <span key="n" className="flex min-w-0 items-center gap-2">
        <span className="w-4 shrink-0 text-[11px] text-muted-foreground">{i + 1}</span>
        <span className="truncate" title={x.name}>{x.name}</span>
      </span>,
      x.orders,
      inr(x.value),
      share(x.value, whole),
    ])

  return (
    <div className="space-y-5">
      {header}
      {error && <ErrorBox text={error} />}

      <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`}>
        {/* ── What needs doing today ── */}
        <div className="glass-card flex flex-wrap items-center gap-2 rounded-xl px-4 py-3">
          {openChecks.length === 0 ? (
            <span className="flex items-center gap-2 text-sm font-medium text-emerald-500">
              <CheckCircle2 size={16} /> All {checks.length} checks are clear — nothing is late, overdue or waiting.
            </span>
          ) : (
            <>
              <span className="mr-1 flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <AlertCircle size={16} className="text-rose-500" /> Needs action
              </span>
              {openChecks.map((c) => {
                const body = (
                  <>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: TONE_HEX[c.tone] }} />
                    <b className="font-semibold tabular-nums text-foreground">{c.count}</b>
                    <span className="text-foreground">{c.label}</span>
                    {c.value ? <span className="whitespace-nowrap tabular-nums text-muted-foreground">· {inr(c.value)}</span> : null}
                  </>
                )
                const cls = 'flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs transition-colors hover:border-primary/50'
                if (c.key === 'approvals')
                  return (
                    <button key={c.key} type="button" onClick={toApprovals} className={cls}>
                      {body}
                    </button>
                  )
                return c.href ? (
                  <Link key={c.key} href={c.href} className={cls}>
                    {body}
                  </Link>
                ) : (
                  <span key={c.key} className={cls}>
                    {body}
                  </span>
                )
              })}
              {clearCount > 0 && (
                <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
                  <CheckCircle2 size={12} className="text-emerald-500" /> {clearCount} other {clearCount === 1 ? 'check is' : 'checks are'} clear
                </span>
              )}
            </>
          )}
        </div>

        {/* ── Eight figures ── */}
        {figures.length > 0 && <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{figures}</div>}

        {/* ── The period in one table ── */}
        {rows.length > 0 && (
          <DashCard icon={Table2} title="The period in figures" hint={`${nowHead} against the ${beforeHead.toLowerCase()} · "Open now" and "Needs action" are as of today`}>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[900px] table-fixed border-separate border-spacing-0 text-[13px]">
                <colgroup>
                  <col className="w-[11%]" />
                  <col className="w-[16%]" />
                  <col className="w-[15%]" />
                  <col className="w-[11%]" />
                  <col className="w-[10%]" />
                  <col className="w-[17%]" />
                  <col className="w-[20%]" />
                </colgroup>
                <thead>
                  <tr className="bg-secondary/70 text-[10.5px] uppercase tracking-wider text-muted-foreground">
                    <th className="border-b border-r border-border px-3 py-2.5 text-left font-semibold">Area</th>
                    <th className="border-b border-border px-3 py-2.5 text-left font-semibold">What</th>
                    <th className="border-b border-border px-3 py-2.5 text-right font-semibold">{nowHead}</th>
                    <th className="border-b border-border px-3 py-2.5 text-right font-semibold">{beforeHead}</th>
                    <th className="border-b border-border px-3 py-2.5 text-right font-semibold">Change</th>
                    <th className="border-b border-border px-3 py-2.5 text-right font-semibold">Open now</th>
                    <th className="border-b border-border py-2.5 pl-6 pr-3 text-left font-semibold">Needs action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const first = i === 0 || rows[i - 1].area !== r.area
                    const span = rows.filter((x) => x.area === r.area).length
                    const lastRow = i === rows.length - 1
                    const lastInArea = lastRow || rows[i + 1].area !== r.area
                    // A firm line between areas, a light one between rows, none under the last.
                    const line = lastRow ? '' : lastInArea ? 'border-b border-border' : 'border-b border-border/50'
                    const td = `px-3 py-2.5 align-middle ${line}`
                    return (
                      <tr key={`${r.area}-${r.what}`} className="transition-colors hover:bg-secondary/40">
                        {first && (
                          <td
                            rowSpan={span}
                            className={`border-r border-border bg-secondary/30 px-3 py-2.5 align-top text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground ${
                              i + span < rows.length ? 'border-b' : ''
                            }`}
                          >
                            {r.area}
                          </td>
                        )}
                        <td className={td}>
                          <Link href={r.href} className="font-medium text-foreground hover:text-primary hover:underline">
                            {r.what}
                          </Link>
                        </td>
                        <td className={`${td} text-right`}>{figure(r.now)}</td>
                        <td className={`${td} text-right tabular-nums text-muted-foreground`}>{r.prev ?? '—'}</td>
                        <td className={`${td} text-right`}>{r.change ?? <span className="text-muted-foreground">—</span>}</td>
                        <td className={`${td} text-right`}>{figure(r.open)}</td>
                        <td className={`${td} pl-6`}>
                          {r.action ? (
                            <ActionTag {...r.action} />
                          ) : r.watched ? (
                            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-500">
                              <CheckCircle2 size={13} /> Clear
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </DashCard>
        )}

        {/* ── The three charts, and who owes whom ── */}
        <div className="grid gap-5 lg:grid-cols-2">
          {s && (
            <DashCard icon={ArrowLeftRight} title="Orders in vs orders out" hint="Sales orders booked against goods dispatched — is the order book growing or shrinking?" href="/sales/orders" hrefLabel="Orders">
              <OrdersInOut data={data} />
            </DashCard>
          )}
          {pr && (
            <DashCard icon={Factory} title="Production: made vs target" hint="Pieces made each day against the day's target, last 14 days" href="/production/floor" hrefLabel="Floor">
              <MadeVsTarget data={data} />
            </DashCard>
          )}
          {m && (
            <DashCard icon={IndianRupee} title="Money in vs money out" hint="Collected from customers against paid to suppliers" href="/sales/payments" hrefLabel="Payments">
              <MoneyInOut data={data} />
            </DashCard>
          )}
          {m && (
            <DashCard icon={Scale} title="Outstanding — to collect and to pay" hint="Unpaid customer invoices and supplier bills as of today, by how far past their due date">
              <OutstandingTable receivable={m.receivable} payable={m.payable} />
              <div className="mt-3 grid grid-cols-3 gap-2">
                <div className="min-w-0 rounded-lg border border-border bg-secondary/30 px-3 py-2">
                  <p className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">To collect this week</p>
                  <p className="mt-0.5 truncate text-base font-semibold tabular-nums text-foreground">{inr(m.receivable.dueWeek)}</p>
                </div>
                <div className="min-w-0 rounded-lg border border-border bg-secondary/30 px-3 py-2">
                  <p className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">To pay this week</p>
                  <p className="mt-0.5 truncate text-base font-semibold tabular-nums text-foreground">{inr(m.payable.dueWeek)}</p>
                </div>
                <div className="min-w-0 rounded-lg border border-border bg-secondary/30 px-3 py-2">
                  <p className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">Net position</p>
                  <p className={`mt-0.5 truncate text-base font-semibold tabular-nums ${m.receivable.total >= m.payable.total ? 'text-emerald-500' : 'text-rose-500'}`}>
                    {m.receivable.total >= m.payable.total ? '+' : ''}
                    {inr(m.receivable.total - m.payable.total)}
                  </p>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                {m.receivable.total >= m.payable.total
                  ? `Customers owe us ${inr(m.receivable.total - m.payable.total)} more than we owe suppliers.`
                  : `We owe suppliers ${inr(m.payable.total - m.receivable.total)} more than customers owe us.`}{' '}
                <Link href="/sales/payments" className="text-primary hover:underline">
                  Customer outstanding
                </Link>{' '}
                ·{' '}
                <Link href="/reports/supplier-outstanding" className="text-primary hover:underline">
                  Supplier outstanding
                </Link>
              </p>
            </DashCard>
          )}
        </div>

        {/* ── Partners and the floor ── */}
        {(s || p || pr) && (
          <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
            {s && (
              <DashCard icon={Users} title="Top customers" hint={`By orders booked over ${periodWords}, before GST`} href="/sales/orders" hrefLabel="Orders">
                <MiniTable
                  heads={[{ label: 'Customer' }, { label: 'Orders', right: true }, { label: 'Value', right: true }, { label: 'Share', right: true }]}
                  rows={partnerRows(s.customers, s.booked.value)}
                  empty="No sales orders booked in this period."
                />
              </DashCard>
            )}
            {p && (
              <DashCard icon={ShoppingBag} title="Top suppliers" hint={`By purchase orders over ${periodWords}, before GST`} href="/purchase/orders" hrefLabel="POs">
                <MiniTable
                  heads={[{ label: 'Supplier' }, { label: 'POs', right: true }, { label: 'Value', right: true }, { label: 'Share', right: true }]}
                  rows={partnerRows(p.suppliers, p.ordered.value)}
                  empty="Nothing ordered in this period."
                />
              </DashCard>
            )}
            {pr && (
              <DashCard icon={Factory} title="Production lines today" hint="Each line's target, what it made and rejected" href="/production/floor" hrefLabel="Floor">
                <MiniTable
                  heads={[{ label: 'Line' }, { label: 'Target', right: true }, { label: 'Made', right: true }, { label: 'Rejected', right: true }, { label: 'Efficiency', right: true }]}
                  rows={pr.lines.map((l) => [
                    <span key="l" className="truncate" title={l.isJobWork ? 'Job work unit' : 'Our own line'}>
                      {l.line}
                      {l.isJobWork && <span className="text-[11px] text-muted-foreground"> · job work</span>}
                    </span>,
                    l.target ? l.target.toLocaleString('en-IN') : '—',
                    l.achieved.toLocaleString('en-IN'),
                    l.rejection ? <span key="r" className="text-rose-500">{l.rejection.toLocaleString('en-IN')}</span> : '—',
                    l.efficiency == null ? '—' : `${l.efficiency}%`,
                  ])}
                  total={
                    pr.lines.length > 1
                      ? [
                          'All lines',
                          pr.today.target ? pr.today.target.toLocaleString('en-IN') : '—',
                          pr.today.achieved.toLocaleString('en-IN'),
                          pr.today.rejection ? pr.today.rejection.toLocaleString('en-IN') : '—',
                          pr.today.efficiency == null ? '—' : `${pr.today.efficiency}%`,
                        ]
                      : undefined
                  }
                  empty="No production entered today."
                />
              </DashCard>
            )}
          </div>
        )}

        {/* ── The stores ── */}
        {inv && (
          <div className="grid gap-5 lg:grid-cols-2">
            <DashCard icon={Boxes} title="Stock by type" hint="What the stock is worth now, by kind of item" href="/inventory/dashboard" hrefLabel="Stores">
              <MiniTable
                heads={[{ label: 'Type' }, { label: 'Items', right: true }, { label: 'Value', right: true }, { label: 'Share', right: true }]}
                rows={inv.byType.map((t) => [t.label, t.items.toLocaleString('en-IN'), inr(t.value), share(t.value, inv.stockValue)])}
                total={inv.byType.length > 1 ? ['Total', inv.items.toLocaleString('en-IN'), inr(inv.stockValue), '100%'] : undefined}
                empty="No stock yet."
              />
              {inv.fixedAssets.items > 0 && (
                <p className="mt-3 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  Not in the stock value: <span className="font-semibold tabular-nums text-foreground">{inr(inv.fixedAssets.value)}</span> of fixed assets
                  ({plural(inv.fixedAssets.items, 'item')}) — they belong to the asset register, not to closing stock.
                </p>
              )}
            </DashCard>
            <DashCard icon={Warehouse} title="To reorder" hint="Lowest stock against its reorder level" href="/inventory/stock?low=true" hrefLabel={inv.toReorder ? `All ${inv.toReorder}` : 'Stock'}>
              <MiniTable
                heads={[{ label: 'Item' }, { label: 'On hand', right: true }, { label: 'Reorder at', right: true }, { label: 'Cover', right: true }]}
                rows={inv.reorder.slice(0, 6).map((r) => [
                  <Link key="i" href={`/inventory/stock/${r.itemId}`} className="block truncate hover:text-primary hover:underline" title={r.name}>
                    {r.name}
                    {itemShade(r) && <span className="text-muted-foreground"> · {itemShade(r)}</span>}
                  </Link>,
                  `${r.onHand.toLocaleString('en-IN')} ${r.uom}`,
                  `${r.reorderLevel.toLocaleString('en-IN')} ${r.uom}`,
                  <span key="c" className={r.cover < 25 ? 'font-semibold text-rose-500' : r.cover < 75 ? 'text-amber-500' : 'text-emerald-500'}>
                    {Math.round(r.cover)}%
                  </span>,
                ])}
                empty="Nothing is below its reorder level."
              />
            </DashCard>
          </div>
        )}

        {/* ── Waiting for a signature, and what just happened ── */}
        <div className="grid gap-5 xl:grid-cols-3">
          <div id="approvals" className="scroll-mt-4 xl:col-span-2">
            <DashCard
              className="h-full"
              icon={FileCheck2}
              title="Waiting for approval"
              hint={
                approvals.approvals
                  ? `${plural(approvals.approvals.length, 'document')} waiting · approve here, or open the document first`
                  : 'Purchase orders, sales orders and requisitions waiting for a sign-off'
              }
            >
              <ApprovalsPanel {...approvals} />
            </DashCard>
          </div>
          <DashCard icon={History} title="Latest entries" hint="The latest entries across the system">
            <LiveFeed feed={data.activity.feed} />
          </DashCard>
        </div>
      </div>
    </div>
  )
}

function ErrorBox({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
      <p className="text-sm text-red-400">{text}</p>
    </div>
  )
}
