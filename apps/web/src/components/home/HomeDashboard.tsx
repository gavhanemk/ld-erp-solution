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
import type { Check, HomeData, Partner } from './types'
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
 * Up or down on the period before. `good` says which way is good news: more
 * sales is, more buying is neither. Past ten times it reads ">999%".
 */
function ChangeTag({ change, now, good = 'up' }: { change: number | null; now: number; good?: 'up' | 'none' }) {
  if (change == null)
    return <span className="text-muted-foreground">{now ? 'nothing before' : '—'}</span>
  const pct = Math.round(Math.abs(change) * 100)
  const up = change >= 0
  const tone = good === 'none' || pct === 0 ? 'text-muted-foreground' : up ? 'text-emerald-500' : 'text-rose-500'
  return (
    <span className={`font-semibold tabular-nums ${tone}`}>
      {pct === 0 ? '±0%' : `${up ? '▲' : '▼'} ${pct > 999 ? '>999' : pct}%`}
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

/** A small table: headings over their figures, an optional total row. */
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
  const cell = (i: number) => `px-2 py-1.5 ${heads[i]?.right ? 'whitespace-nowrap text-right tabular-nums' : 'text-left'} ${i === 0 ? 'w-full max-w-0' : ''}`
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-border text-[11px] text-muted-foreground">
            {heads.map((h, i) => (
              <th key={i} className={`${cell(i)} font-medium`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-b border-border/50 last:border-0">
              {r.map((c, i) => (
                <td key={i} className={`${cell(i)} ${i === 0 ? 'text-foreground' : ''}`}>
                  {i === 0 ? <div className="truncate">{c}</div> : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot>
            <tr className="border-t border-border font-semibold text-foreground">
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
        <ChangeTag change={change} now={now} good={good} />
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
  type Row = {
    area: string
    what: string
    href: string
    now: React.ReactNode
    prev?: React.ReactNode
    change?: React.ReactNode
    open?: React.ReactNode
    action?: React.ReactNode
  }
  const late = (t: string) => <span className="font-medium text-rose-500">{t}</span>
  const soon = (t: string) => <span className="font-medium text-amber-500">{t}</span>
  const rows: Row[] = []
  if (s)
    rows.push(
      {
        area: 'Sales',
        what: 'Orders booked',
        href: `/sales/orders?${range}`,
        now: <>{inr(s.booked.value)} <span className="text-muted-foreground">· {pcs(s.booked.pieces)}</span></>,
        prev: inr(s.booked.previous),
        change: <ChangeTag change={s.booked.change} now={s.booked.value} />,
        open: `${inr(s.openValue)} · ${plural(s.openOrders, 'order')}`,
        action: s.late ? late(`${s.late} late`) : s.drafts ? soon(`${plural(s.drafts, 'draft')}`) : undefined,
      },
      {
        area: 'Sales',
        what: 'Dispatched',
        href: `/sales/challan?tab=challans&${range}`,
        now: <>{inr(s.dispatched.value)} <span className="text-muted-foreground">· {pcs(s.dispatched.pieces)}</span></>,
        prev: inr(s.dispatched.previous),
        change: <ChangeTag change={s.dispatched.change} now={s.dispatched.value} />,
        action: s.dueWeek ? soon(`${s.dueWeek} due this week`) : undefined,
      },
    )
  if (s && m)
    rows.push({
      area: 'Sales',
      what: 'Invoiced',
      href: '/sales/invoices',
      now: inr(m.invoiced.value),
      prev: inr(m.invoiced.previous),
      change: <ChangeTag change={m.invoiced.change} now={m.invoiced.value} />,
    })
  if (p)
    rows.push(
      {
        area: 'Purchase',
        what: 'Ordered',
        href: '/purchase/orders',
        now: <>{inr(p.ordered.value)} <span className="text-muted-foreground">· {plural(p.ordered.orders, 'PO', 'POs')}</span></>,
        prev: inr(p.ordered.previous),
        change: <ChangeTag change={p.ordered.change} now={p.ordered.value} good="none" />,
        open: `${inr(p.openValue)} to arrive · ${plural(p.openOrders, 'PO', 'POs')}`,
        action: p.late ? late(`${p.late} late · ${inr(p.lateValue)}`) : p.drafts ? soon(`${plural(p.drafts, 'draft')}`) : undefined,
      },
      {
        area: 'Purchase',
        what: 'Goods received',
        href: '/purchase/grn',
        now: inr(p.received),
        open: p.unbilledValue ? `${inr(p.unbilledValue)} not billed` : undefined,
        action: p.unbilled ? soon(`${plural(p.unbilled, 'PO', 'POs')} to bill`) : undefined,
      },
    )
  if (pr)
    rows.push({
      area: 'Production',
      what: 'Pieces made',
      href: '/production/floor',
      now: pcs(pr.made.pieces),
      prev: pcs(pr.made.previous),
      change: <ChangeTag change={pr.made.change} now={pr.made.pieces} />,
      open: `${plural(pr.activeOrders, 'MO', 'MOs')} running`,
      action: pr.lateOrders ? late(`${pr.lateOrders} late`) : undefined,
    })
  if (inv)
    rows.push(
      {
        area: 'Stores',
        what: 'Stock in / out',
        href: '/inventory/dashboard',
        now: `${inr(inv.period.inValue)} in · ${inr(inv.period.outValue)} out`,
        open: `${inr(inv.stockValue)} in stock`,
        action: inv.toReorder ? soon(`${inv.toReorder} to reorder`) : undefined,
      },
      {
        area: 'Stores',
        what: 'Requisitions',
        href: '/inventory/requisitions',
        now: <span className="text-muted-foreground">—</span>,
        open: `${inv.mrPending} to approve · ${inv.mrToIssue} to issue`,
        action: inv.mrPending + inv.mrToIssue ? soon(`${inv.mrPending + inv.mrToIssue} waiting`) : undefined,
      },
      {
        area: 'Stores',
        what: 'Out at job workers',
        href: '/inventory/job-work',
        now: <span className="text-muted-foreground">—</span>,
        open: plural(inv.jobWorkOpen, 'challan'),
        action: inv.jobWorkLate ? late(`${inv.jobWorkLate} past return date`) : undefined,
      },
    )
  if (m)
    rows.push(
      {
        area: 'Money',
        what: 'Collected',
        href: `/sales/payments?tab=receipts&${range}`,
        now: inr(m.collected.value),
        prev: inr(m.collected.previous),
        change: <ChangeTag change={m.collected.change} now={m.collected.value} />,
        open: `${inr(m.receivable.total)} to collect`,
        action: m.receivable.overdue ? late(`${inr(m.receivable.overdue)} overdue`) : undefined,
      },
      {
        area: 'Money',
        what: 'Paid',
        href: '/purchase/payments',
        now: inr(m.paid.value),
        prev: inr(m.paid.previous),
        change: <ChangeTag change={m.paid.change} now={m.paid.value} good="none" />,
        open: `${inr(m.payable.total)} to pay`,
        action: m.payable.overdue ? late(`${inr(m.payable.overdue)} overdue`) : m.payable.dueWeek ? soon(`${inr(m.payable.dueWeek)} due this week`) : undefined,
      },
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
          <DashCard icon={Table2} title="The period in figures" hint={`${periodWords[0].toUpperCase()}${periodWords.slice(1)} against ${beforeWords} · open now and what needs action are as of today`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[13px]">
                <thead>
                  <tr className="border-b border-border text-[11px] text-muted-foreground">
                    <th className="px-2 py-1.5 text-left font-medium">Area</th>
                    <th className="px-2 py-1.5 text-left font-medium">What</th>
                    <th className="px-2 py-1.5 text-right font-medium">This period</th>
                    <th className="px-2 py-1.5 text-right font-medium">Before</th>
                    <th className="px-2 py-1.5 text-right font-medium">Change</th>
                    <th className="px-2 py-1.5 text-right font-medium">Open now</th>
                    <th className="px-2 py-1.5 text-left font-medium">Needs action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const first = i === 0 || rows[i - 1].area !== r.area
                    return (
                      <tr key={`${r.area}-${r.what}`} className={`${first && i > 0 ? 'border-t border-border' : ''} hover:bg-secondary/50`}>
                          <td className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{first ? r.area : ''}</td>
                          <td className="px-2 py-1.5">
                            <Link href={r.href} className="text-foreground hover:text-primary hover:underline">
                              {r.what}
                            </Link>
                          </td>
                          <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-foreground">{r.now}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{r.prev ?? '—'}</td>
                          <td className="px-2 py-1.5 text-right">{r.change ?? <span className="text-muted-foreground">—</span>}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-foreground">{r.open ?? <span className="text-muted-foreground">—</span>}</td>
                          <td className="px-2 py-1.5">{r.action ?? <span className="text-emerald-500">Clear</span>}</td>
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
            <DashCard icon={Scale} title="Who owes whom" hint="Outstanding today, by how late it is" href="/reports/supplier-outstanding" hrefLabel="Supplier outstanding">
              <MiniTable
                heads={[{ label: 'Age' }, { label: 'We owe suppliers', right: true }, { label: 'Customers owe us', right: true }]}
                rows={m.receivable.buckets.map((b, i) => {
                  const pay = m.payable.buckets.find((x) => x.key === b.key) ?? m.payable.buckets[i]
                  const overdue = b.key !== 'notDue'
                  const cell = (v: number, n: number) =>
                    v ? (
                      <span className={overdue ? 'text-rose-500' : 'text-foreground'}>
                        {inr(v)} <span className="text-[11px] text-muted-foreground">· {n}</span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )
                  return [b.label, cell(pay?.value ?? 0, pay?.count ?? 0), cell(b.value, b.count)]
                })}
                total={['Total', inr(m.payable.total), inr(m.receivable.total)]}
                empty="Nobody owes anybody anything."
              />
              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border/60 pt-3 text-xs">
                <div>
                  <p className="text-muted-foreground">Due this week — we pay</p>
                  <p className="text-base font-semibold tabular-nums text-foreground">{inr(m.payable.dueWeek)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Due this week — we collect</p>
                  <p className="text-base font-semibold tabular-nums text-foreground">{inr(m.receivable.dueWeek)}</p>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">Figures are amounts · the small number is how many bills</p>
            </DashCard>
          )}
        </div>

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
